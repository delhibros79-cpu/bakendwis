const admin = require("firebase-admin");
const { recordDailyTaskProgressForUsers } = require("./dailyTaskHelper");

const SAFE_ZONES = [0, 8, 13, 21, 26, 34, 39, 47];

// --- IN-MEMORY BOT POOL FOR LUDO ---
const ludoBotProfiles = new Map();
const ludoAvailableBots = new Set();
const ludoRoomBotTimers = new Map(); // roomId => { initialTimer: Timeout, intervalTimer: Timeout }
const ludoActiveBotTurnLocks = new Map(); // roomId => timestamp

// --- HELPER: GET NEXT TURN COLOR ---
const getNextTurnColor = (currentTurn, playersMap, tokensMap) => {
    const colors = ['red', 'blue', 'green', 'yellow'];
    const currentTurnIndex = colors.indexOf(currentTurn);
    let nextPlayerIndex = (currentTurnIndex + 1) % 4;
    let loopCount = 0;
    
    while (loopCount < 4) {
        const nextColor = colors[nextPlayerIndex];
        const nextPlayer = playersMap[nextPlayerIndex];
        
        if (nextPlayer && nextPlayer.id) {
            const hasWon = (tokensMap[nextColor] || []).every(t => t.position === 'finished' || t.position === 'abandoned');
            if (!hasWon) {
                return nextColor;
            }
        }
        nextPlayerIndex = (nextPlayerIndex + 1) % 4;
        loopCount++;
    }
    return currentTurn;
};

// --- HELPER: INITIALIZE BOT PROFILES ---
function initLudoBots(db) {
    try {
        db.collection('userProfiles').where('isBot', '==', true).get().then(snapshot => {
            snapshot.forEach(doc => {
                const data = doc.data();
                ludoBotProfiles.set(doc.id, { id: doc.id, ...data });
                ludoAvailableBots.add(doc.id);
            });
            console.log(`🎲 [Ludo Bots] Loaded ${ludoAvailableBots.size} bot profiles for Ludo.`);
        }).catch(err => console.error("Error loading ludo bots:", err));

        db.collection('userProfiles').where('isBot', '==', true).onSnapshot(snap => {
            snap.docChanges().forEach(change => {
                if (change.type === 'added' || change.type === 'modified') {
                    const doc = change.doc;
                    ludoBotProfiles.set(doc.id, { id: doc.id, ...doc.data() });
                    ludoAvailableBots.add(doc.id);
                }
            });
        }, err => console.error("Ludo bot sync error:", err));
    } catch (e) {
        console.error("Failed to init Ludo bots:", e);
    }
}

// --- STOP ALL BOT JOIN TIMERS FOR A ROOM ---
function stopLudoRoomTimers(roomId) {
    const timers = ludoRoomBotTimers.get(roomId);
    if (timers) {
        if (timers.initialTimer) clearTimeout(timers.initialTimer);
        if (timers.intervalTimer) clearTimeout(timers.intervalTimer);
        ludoRoomBotTimers.delete(roomId);
    }
}

// --- ATOMICALLY SEAT ONE BOT IN A LUDO ROOM ---
async function seatOneBotInLudoRoom(roomId, db, io) {
    if (ludoBotProfiles.size === 0) return false;
    
    try {
        const ludoRef = db.collection('ludoSessions').doc(String(roomId));
        let seatedBotInfo = null;
        let seatedIndex = null;

        await db.runTransaction(async (t) => {
            const docSnap = await t.get(ludoRef);
            if (!docSnap.exists) return;
            const data = docSnap.data();

            if (data.status !== 'pending' || data.password) return;

            const maxPlayers = data.maxPlayers || 4;
            const lockedSeats = data.lockedSeats || [];
            const players = { ...(data.players || {}) };
            const currentSeated = Object.keys(players).map(k => players[k]?.id).filter(Boolean);

            if (currentSeated.length >= maxPlayers) return; // Room full

            // Find first empty seat from 0, 1, 2, 3 that is not locked
            let emptySeat = null;
            for (let i = 0; i < 4; i++) {
                if (lockedSeats.includes(i)) continue;
                if (!players[i]) {
                    emptySeat = i;
                    break;
                }
            }
            if (emptySeat === null) return;

            // Pick a bot not already in this room
            const candidates = Array.from(ludoBotProfiles.values()).filter(b => !currentSeated.includes(b.id));
            if (candidates.length === 0) return;

            const chosenBot = candidates[Math.floor(Math.random() * candidates.length)];
            const botPlayerInfo = {
                id: chosenBot.id,
                username: chosenBot.username || `Player_${Math.floor(Math.random() * 9000 + 1000)}`,
                photoURL: chosenBot.photoURL || `https://i.pravatar.cc/150?u=${chosenBot.id}`,
                isBot: true
            };

            players[emptySeat] = botPlayerInfo;
            const newSeated = Array.from(new Set([...currentSeated, chosenBot.id])).slice(0, 4);

            t.update(ludoRef, {
                players: players,
                seatedPlayerUserIds: newSeated,
                playerUserIds: admin.firestore.FieldValue.arrayUnion(chosenBot.id)
            });

            seatedBotInfo = botPlayerInfo;
            seatedIndex = emptySeat;
        });

        if (seatedBotInfo && seatedIndex !== null && io) {
            console.log(`🤖 [Ludo Bot] Bot "${seatedBotInfo.username}" sat in seat ${seatedIndex} in room ${roomId}.`);
            io.to(roomId).emit("ludo_room_update", {
                type: 'TAKE_SEAT',
                seatIndex: seatedIndex,
                player: seatedBotInfo,
                userId: seatedBotInfo.id
            });
            return true;
        }
    } catch (e) {
        console.error(`[Ludo Bot] Error seating bot in room ${roomId}:`, e);
    }
    return false;
}

// --- SCHEDULE BOTS FOR PENDING ROOM (Wait 10s after vacancy, then every 2-3s until full) ---
function scheduleLudoBots(roomId, db, io, initialDelay = 10000) {
    if (ludoRoomBotTimers.has(roomId)) return; // Already scheduled

    const timerState = { initialTimer: null, intervalTimer: null };
    ludoRoomBotTimers.set(roomId, timerState);

    console.log(`⏳ [Ludo Bot] Scheduled bot entry for room ${roomId}: Waiting ${initialDelay / 1000}s before next bot...`);

    // Wait initialDelay (10s) before first bot enters
    timerState.initialTimer = setTimeout(async () => {
        timerState.initialTimer = null;

        const sessionDoc = await db.collection('ludoSessions').doc(String(roomId)).get();
        if (!sessionDoc.exists) return stopLudoRoomTimers(roomId);
        const data = sessionDoc.data();

        if (data.status !== 'pending' || data.password) {
            return stopLudoRoomTimers(roomId);
        }

        const maxPlayers = data.maxPlayers || 4;
        const seated = data.seatedPlayerUserIds || [];
        if (seated.length >= maxPlayers) {
            return stopLudoRoomTimers(roomId);
        }

        // Seat the first bot
        await seatOneBotInLudoRoom(roomId, db, io);

        // Continue filling at intervals of 2 to 3 seconds until room is full
        const scheduleNext = () => {
            const nextDelay = Math.floor(Math.random() * 1000) + 2000; // 2000ms - 3000ms (2 to 3s)
            timerState.intervalTimer = setTimeout(async () => {
                timerState.intervalTimer = null;

                const checkDoc = await db.collection('ludoSessions').doc(String(roomId)).get();
                if (!checkDoc.exists) return stopLudoRoomTimers(roomId);
                const curData = checkDoc.data();

                if (curData.status !== 'pending' || curData.password) {
                    return stopLudoRoomTimers(roomId);
                }

                const curMaxPlayers = curData.maxPlayers || 4;
                const curSeated = curData.seatedPlayerUserIds || [];
                if (curSeated.length >= curMaxPlayers) {
                    console.log(`✅ [Ludo Bot] Room ${roomId} is now full (${curSeated.length}/${curMaxPlayers}). Stopping bot join.`);
                    return stopLudoRoomTimers(roomId);
                }

                await seatOneBotInLudoRoom(roomId, db, io);

                // Check again and schedule next if still not full
                const recheckDoc = await db.collection('ludoSessions').doc(String(roomId)).get();
                if (recheckDoc.exists && recheckDoc.data().status === 'pending' && (recheckDoc.data().seatedPlayerUserIds || []).length < curMaxPlayers) {
                    scheduleNext();
                } else {
                    stopLudoRoomTimers(roomId);
                }
            }, nextDelay);
        };

        scheduleNext();
    }, initialDelay);
}

// --- MONITOR PENDING ROOMS FOR BOTS ---
function monitorPendingLudoRooms(db, io) {
    db.collection('ludoSessions').where('status', '==', 'pending').onSnapshot((snapshot) => {
        snapshot.forEach((doc) => {
            const d = doc.data();
            const roomId = doc.id;

            if (d.password) {
                stopLudoRoomTimers(roomId);
                return;
            }

            const maxPlayers = d.maxPlayers || 4;
            const seatedIds = d.seatedPlayerUserIds || [];
            if (seatedIds.length >= maxPlayers) {
                stopLudoRoomTimers(roomId);
                return;
            }

            // Only enter bots if there is at least one real human player who created or joined the room
            const hasRealPlayer = seatedIds.some(id => !ludoBotProfiles.has(id));
            if (!hasRealPlayer) {
                stopLudoRoomTimers(roomId);
                return;
            }

            // Schedule bots with 10s initial wait, then 2-3s difference
            if (!ludoRoomBotTimers.has(roomId)) {
                scheduleLudoBots(roomId, db, io, 10000);
            }
        });
    }, err => console.error("Ludo pending room monitor error:", err));
}

// --- CORE SERVER-SIDE ROLL LOGIC (Shared by Human HTTP/Socket and Bot Gameplay) ---
async function performLudoRollCore(roomId, db, io, isBot = false, uid = null) {
    const ludoRef = db.collection('ludoSessions').doc(String(roomId));
    const docSnap = await ludoRef.get();
    if (!docSnap.exists) throw new Error("Ludo session not found");

    const session = docSnap.data();
    if (session.status !== 'playing') throw new Error("Game session is not in progress");

    if (session.waitingForTokenSelection === true || session.diceValue !== null) {
        throw new Error("Dice already rolled for this turn");
    }

    const currentTurnColor = session.turn || 'red';
    const colors = ['red', 'blue', 'green', 'yellow'];
    const turnIndex = colors.indexOf(currentTurnColor);
    const turnPlayer = (session.players || {})[turnIndex];

    if (!turnPlayer) throw new Error("No player assigned to current turn");

    if (!isBot && turnPlayer.id !== uid) {
        throw new Error("It is not your turn to roll the dice");
    }

    const newDiceValue = Math.floor(Math.random() * 6) + 1;
    let consecutiveSixes = session.consecutiveSixes || 0;
    if (newDiceValue === 6) {
        consecutiveSixes++;
    } else {
        consecutiveSixes = 0;
    }

    // ⚡ 3 Consecutive Sixes Penalty: Turn forfeited and passed to next player!
    if (consecutiveSixes >= 3) {
        const nextTurnColor = getNextTurnColor(currentTurnColor, session.players || {}, session.tokens || {});
        await ludoRef.update({
            diceValue: 6,
            consecutiveSixes: 0,
            waitingForTokenSelection: false,
            movableTokenIds: [],
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        if (io) {
            io.to(roomId).emit("ludo_game_update", {
                type: 'THREE_SIXES_PENALTY',
                diceValue: 6,
                turn: currentTurnColor,
                nextTurn: nextTurnColor
            });
        }

        setTimeout(async () => {
            try {
                await ludoRef.update({
                    turn: nextTurnColor,
                    diceValue: null,
                    consecutiveSixes: 0,
                    waitingForTokenSelection: false,
                    movableTokenIds: []
                });
                if (io) {
                    io.to(roomId).emit("ludo_game_update", {
                        type: 'TURN_CHANGE',
                        turn: nextTurnColor
                    });
                }
            } catch (err) {
                console.error('[Ludo] Three sixes advance error:', err);
            }
        }, 1500);

        return { diceValue: 6, movableTokenIds: [], threeSixesPenalty: true };
    }

    const playerTokens = (session.tokens || {})[currentTurnColor] || [];
    let movable = [];

    if (newDiceValue === 6) {
        movable = playerTokens.filter(t => {
            if (t.position === 'finished' || t.position === 'abandoned') return false;
            if (t.position === 'home') return true;
            const currentIndex = t.position === 'start' ? 0 : (t.pathIndex || 0);
            return currentIndex + newDiceValue <= 56;
        }).map(t => t.id);
    } else {
        movable = playerTokens.filter(t => {
            const currentIndex = t.position === 'start' ? 0 : (t.pathIndex || 0);
            return (t.position === 'start' || t.position === 'in-play') && currentIndex + newDiceValue <= 56;
        }).map(t => t.id);
    }

    if (movable.length === 0) {
        // No movable tokens: show dice roll, wait 1.2s, advance turn
        const nextTurnColor = getNextTurnColor(currentTurnColor, session.players || {}, session.tokens || {});
        const rollUpdate = {
            diceValue: newDiceValue,
            consecutiveSixes: 0,
            lastDiceRolledBy: turnPlayer.id,
            waitingForTokenSelection: false,
            movableTokenIds: [],
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };
        await ludoRef.update(rollUpdate);

        if (io) {
            io.to(roomId).emit("ludo_game_update", {
                type: 'ROLL_NO_MOVES',
                diceValue: newDiceValue,
                turn: currentTurnColor,
                nextTurn: nextTurnColor
            });
        }

        setTimeout(async () => {
            try {
                await ludoRef.update({
                    turn: nextTurnColor,
                    diceValue: null,
                    waitingForTokenSelection: false,
                    movableTokenIds: []
                });
                if (io) {
                    io.to(roomId).emit("ludo_game_update", {
                        type: 'TURN_CHANGE',
                        turn: nextTurnColor
                    });
                }
            } catch (err) {
                console.error('[Ludo API] Turn advance error:', err);
            }
        }, 1200);

    } else {
        // Movable tokens exist: wait for selection (human click or bot AI)
        const rollUpdate = {
            diceValue: newDiceValue,
            consecutiveSixes,
            waitingForTokenSelection: true,
            movableTokenIds: movable,
            lastDiceRolledBy: turnPlayer.id,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };
        await ludoRef.update(rollUpdate);

        if (io) {
            io.to(roomId).emit("ludo_game_update", {
                type: 'ROLL_SUCCESS',
                diceValue: newDiceValue,
                movableTokenIds: movable,
                turn: currentTurnColor
            });
        }
    }

    return { diceValue: newDiceValue, movableTokenIds: movable };
}

// --- CORE SERVER-SIDE MOVE LOGIC (Shared by Human HTTP/Socket and Bot Gameplay) ---
async function performLudoMoveCore(roomId, tokenId, db, io, isBot = false, uid = null) {
    const ludoRef = db.collection('ludoSessions').doc(String(roomId));
    
    let resultPayload = null;

    await db.runTransaction(async (t) => {
        const docSnap = await t.get(ludoRef);
        if (!docSnap.exists) throw new Error("Room not found");
        const session = docSnap.data();

        if (session.status !== 'playing') throw new Error("Game is not active");
        if (!session.waitingForTokenSelection || session.diceValue === null) throw new Error("Cannot move token now");
        
        const currentTurnColor = session.turn || 'red';
        const colors = ['red', 'blue', 'green', 'yellow'];
        const turnIndex = colors.indexOf(currentTurnColor);
        const turnPlayer = (session.players || {})[turnIndex];

        if (!turnPlayer) throw new Error("Turn player not found");
        if (!isBot && turnPlayer.id !== uid) throw new Error("Not your turn");
        
        if (!session.movableTokenIds || !session.movableTokenIds.includes(tokenId)) {
            throw new Error("Invalid token selection");
        }

        const steps = session.diceValue;
        const newTokens = JSON.parse(JSON.stringify(session.tokens || {}));
        const playerTokens = newTokens[currentTurnColor] || [];
        const tokenIndex = playerTokens.findIndex(tk => tk.id === tokenId);
        if (tokenIndex === -1) throw new Error("Token not found");

        const token = playerTokens[tokenIndex];
        const fromPosition = token.position;
        const fromPathIndex = token.pathIndex || 0;
        let tokenCut = false;
        let reachedHome = false;
        let toPosition = 'start';
        let toPathIndex = 0;

        if (token.position === 'home') {
            if (steps !== 6) throw new Error("Need 6 to leave home");
            toPosition = 'start';
            toPathIndex = 0;
            playerTokens[tokenIndex] = { ...token, position: 'start', pathIndex: 0 };
        } else {
            const newPathIndex = (token.pathIndex || 0) + steps;
            if (newPathIndex > 56) throw new Error("Cannot move past finish");
            toPathIndex = newPathIndex;
            
            if (newPathIndex === 56) {
                toPosition = 'finished';
                reachedHome = true;
                playerTokens[tokenIndex] = { ...token, position: 'finished', pathIndex: 56 };
            } else {
                toPosition = 'in-play';
                playerTokens[tokenIndex] = { ...token, position: 'in-play', pathIndex: newPathIndex };
                
                // Check for collisions / opponent cut on non-safe zones
                const colorOffsets = { red: 0, blue: 13, green: 26, yellow: 39 };
                const myAbsoluteIndex = (colorOffsets[currentTurnColor] + newPathIndex) % 52;

                if (newPathIndex < 51 && !SAFE_ZONES.includes(myAbsoluteIndex)) {
                    for (const oppColor of colors) {
                        if (oppColor === currentTurnColor) continue;
                        const oppTokens = newTokens[oppColor] || [];
                        const oppOffset = colorOffsets[oppColor];

                        const victimIndex = oppTokens.findIndex(tk => {
                            if (tk.position !== 'in-play' || tk.pathIndex >= 51) return false;
                            const oppAbsoluteIndex = (oppOffset + tk.pathIndex) % 52;
                            return oppAbsoluteIndex === myAbsoluteIndex;
                        });

                        if (victimIndex !== -1) {
                            oppTokens[victimIndex] = { ...oppTokens[victimIndex], position: 'home', pathIndex: -1 };
                            newTokens[oppColor] = oppTokens;
                            tokenCut = true;
                            break;
                        }
                    }
                }
            }
        }

        newTokens[currentTurnColor] = playerTokens;
        
        const hasWonNow = playerTokens.every(tk => tk.position === 'finished');
        let newWinners = session.winners || [];
        let gameCompleted = false;

        if (hasWonNow && !newWinners.find(w => w.color === currentTurnColor)) {
            newWinners.push({ name: turnPlayer.username, color: currentTurnColor });
            
            const activePlayersCount = colors.filter(c => (session.players || {})[colors.indexOf(c)]).length;
            if (newWinners.length >= activePlayersCount - 1) {
                gameCompleted = true;
            }
        }

        const updatePayload = {
            tokens: newTokens,
            waitingForTokenSelection: false,
            movableTokenIds: [],
            winners: newWinners,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        let completedUserIds = [];
        if (gameCompleted) {
            updatePayload.status = 'completed';
            updatePayload.diceValue = null;
            const lastColor = colors.find(c => {
                const p = (session.players || {})[colors.indexOf(c)];
                return p && !newWinners.find(w => w.color === c);
            });
            if (lastColor) {
                const lastP = (session.players || {})[colors.indexOf(lastColor)];
                newWinners.push({ name: lastP.username, color: lastColor });
            }
            updatePayload.winners = newWinners;
            completedUserIds = Object.values(session.players || {})
                .filter(p => p && p.id && !p.isBot && !ludoBotProfiles.has(p.id))
                .map(p => p.id);
        } else if ((steps === 6 || tokenCut || reachedHome) && !hasWonNow) {
            // Extra roll granted for rolling 6, cutting token, or reaching Home!
            updatePayload.diceValue = null;
        } else {
            // Advance turn to next player
            updatePayload.turn = getNextTurnColor(currentTurnColor, session.players || {}, newTokens);
            updatePayload.diceValue = null;
            updatePayload.consecutiveSixes = 0;
        }

        t.update(ludoRef, updatePayload);
        resultPayload = { 
            updatePayload, 
            currentTurnColor, 
            tokenId, 
            tokenCut, 
            reachedHome,
            fromPosition,
            fromPathIndex,
            toPosition,
            toPathIndex,
            steps,
            completedUserIds
        };
    });

    if (resultPayload && io) {
        io.to(roomId).emit("ludo_game_update", {
            type: 'TOKEN_MOVED',
            tokenId: resultPayload.tokenId,
            color: resultPayload.currentTurnColor,
            tokens: resultPayload.updatePayload.tokens,
            nextTurn: resultPayload.updatePayload.turn || resultPayload.currentTurnColor,
            tokenCut: resultPayload.tokenCut,
            reachedHome: resultPayload.reachedHome,
            fromPosition: resultPayload.fromPosition,
            fromPathIndex: resultPayload.fromPathIndex,
            toPosition: resultPayload.toPosition,
            toPathIndex: resultPayload.toPathIndex,
            steps: resultPayload.steps
        });
    }

    if (resultPayload && resultPayload.completedUserIds && resultPayload.completedUserIds.length > 0) {
        recordDailyTaskProgressForUsers(db, admin, resultPayload.completedUserIds, 'ludoGames', 1, { maxCap: 1 })
            .catch(err => console.error('[DailyTasks] Ludo task progress error:', err));
    }

    // Auto-delete room from server 30 seconds after game completion
    if (resultPayload && resultPayload.updatePayload && resultPayload.updatePayload.status === 'completed') {
        setTimeout(async () => {
            try {
                await db.collection('ludoSessions').doc(String(roomId)).delete();
                console.log(`🗑️ [Ludo Server] Room ${roomId} automatically deleted after completion.`);
                if (io) {
                    io.to(roomId).emit("ludo_game_update", { type: 'ROOM_DELETED', roomId });
                }
            } catch (e) {
                // ignore if already deleted
            }
        }, 30000);
    }

    return resultPayload;
}

// --- BOT AUTO-TURN RUNNER IN ACTIVE GAMES ---
// When session.status === 'playing', if it is a bot's turn, executes the turn automatically with human-like delays!
function monitorActiveLudoGames(db, io) {
    db.collection('ludoSessions').where('status', '==', 'playing').onSnapshot((snapshot) => {
        snapshot.forEach(async (doc) => {
            const session = doc.data();
            const roomId = doc.id;

            // Stop join timers if still active
            stopLudoRoomTimers(roomId);

            const currentTurnColor = session.turn || 'red';
            const colors = ['red', 'blue', 'green', 'yellow'];
            const turnIndex = colors.indexOf(currentTurnColor);
            const turnPlayer = (session.players || {})[turnIndex];

            if (!turnPlayer) return;

            const isBotTurn = turnPlayer.isBot || ludoBotProfiles.has(turnPlayer.id);

            // If it's a human player's turn, auto-roll or auto-move if AFK:
            if (!isBotTurn) {
                const isAutoPlayer = (session.autoPlayerColors || []).includes(currentTurnColor);

                // 1. Human didn't roll dice: auto-roll after fallback (6s if already in AUTO, 18s if normal)
                if (!session.waitingForTokenSelection && session.diceValue === null) {
                    const humanRollLockKey = `${roomId}_${currentTurnColor}_human_autoroll`;
                    if (!ludoActiveBotTurnLocks.has(humanRollLockKey)) {
                        ludoActiveBotTurnLocks.set(humanRollLockKey, Date.now());
                        const rollDelay = isAutoPlayer ? 6000 : 18000;
                        setTimeout(async () => {
                            try {
                                const freshDoc = await db.collection('ludoSessions').doc(roomId).get();
                                if (!freshDoc.exists) return;
                                const freshData = freshDoc.data();
                                if (freshData.status === 'playing' && freshData.turn === currentTurnColor && !freshData.waitingForTokenSelection && freshData.diceValue === null) {
                                    console.log(`⏰ [Ludo Server] Human ${isAutoPlayer ? 'AUTO mode' : 'AFK timeout'}: Auto-rolling dice for ${turnPlayer.username}...`);
                                    if (!isAutoPlayer) {
                                        await db.collection('ludoSessions').doc(roomId).update({
                                            autoPlayerColors: admin.firestore.FieldValue.arrayUnion(currentTurnColor)
                                        });
                                        if (io) io.to(roomId).emit('ludo_game_update', { type: 'AUTO_MODE_CHANGED', color: currentTurnColor, isAuto: true });
                                    }
                                    await performLudoRollCore(roomId, db, io, true, turnPlayer.id);
                                }
                            } catch (err) {
                                console.error(`[Ludo Server] Human autoroll fallback error:`, err);
                            } finally {
                                ludoActiveBotTurnLocks.delete(humanRollLockKey);
                            }
                        }, rollDelay);
                    }
                }

                // 2. Human has movable tokens:
                // If only 1 choice: client auto-moves in 750ms, server fallback in 3s.
                // If multiple choices: 6s if already in AUTO, 18s if normal.
                if (session.waitingForTokenSelection && session.movableTokenIds && session.movableTokenIds.length > 0) {
                    const isSingleChoice = session.movableTokenIds.length === 1;
                    const delay = isSingleChoice ? 3000 : (isAutoPlayer ? 6000 : 18000);
                    const humanMoveLockKey = `${roomId}_${currentTurnColor}_human_automove`;
                    if (!ludoActiveBotTurnLocks.has(humanMoveLockKey)) {
                        ludoActiveBotTurnLocks.set(humanMoveLockKey, Date.now());
                        setTimeout(async () => {
                            try {
                                const freshDoc = await db.collection('ludoSessions').doc(roomId).get();
                                if (!freshDoc.exists) return;
                                const freshData = freshDoc.data();
                                if (freshData.status === 'playing' && freshData.turn === currentTurnColor && freshData.waitingForTokenSelection && (freshData.movableTokenIds || []).length > 0) {
                                    const tokenToMove = freshData.movableTokenIds[0];
                                    console.log(`⏰ [Ludo Server] Human ${isSingleChoice ? 'single choice' : (isAutoPlayer ? 'AUTO mode' : 'AFK timeout')} auto-moving token ${tokenToMove} for ${turnPlayer.username}...`);
                                    if (!isSingleChoice && !isAutoPlayer) {
                                        await db.collection('ludoSessions').doc(roomId).update({
                                            autoPlayerColors: admin.firestore.FieldValue.arrayUnion(currentTurnColor)
                                        });
                                        if (io) io.to(roomId).emit('ludo_game_update', { type: 'AUTO_MODE_CHANGED', color: currentTurnColor, isAuto: true });
                                    }
                                    await performLudoMoveCore(roomId, tokenToMove, db, io, true, turnPlayer.id);
                                }
                            } catch (err) {
                                console.error(`[Ludo Server] Human automove fallback error:`, err);
                            } finally {
                                ludoActiveBotTurnLocks.delete(humanMoveLockKey);
                            }
                        }, delay);
                    }
                }
                return;
            }

            // Check lock to avoid duplicate actions
            const lockKey = `${roomId}_${currentTurnColor}_${session.waitingForTokenSelection ? 'move' : 'roll'}`;
            if (ludoActiveBotTurnLocks.has(lockKey)) return;
            ludoActiveBotTurnLocks.set(lockKey, Date.now());

            setTimeout(() => ludoActiveBotTurnLocks.delete(lockKey), 10000); // 10s safety release

            // CASE 1: Bot needs to roll the dice!
            if (!session.waitingForTokenSelection && session.diceValue === null) {
                const rollDelay = Math.floor(Math.random() * 500) + 1200; // 1.2s - 1.7s natural hesitation
                setTimeout(async () => {
                    try {
                        const freshDoc = await db.collection('ludoSessions').doc(roomId).get();
                        if (!freshDoc.exists) return;
                        const freshData = freshDoc.data();
                        if (freshData.status !== 'playing' || freshData.turn !== currentTurnColor || freshData.diceValue !== null) {
                            return;
                        }

                        console.log(`🤖 [Ludo Bot] Bot "${turnPlayer.username}" rolling dice for turn ${currentTurnColor}...`);
                        await performLudoRollCore(roomId, db, io, true, turnPlayer.id);
                    } catch (err) {
                        console.error(`[Ludo Bot] Roll error for bot in ${roomId}:`, err);
                    } finally {
                        ludoActiveBotTurnLocks.delete(lockKey);
                    }
                }, rollDelay);
            }

            // CASE 2: Bot has rolled and needs to select a token to move!
            if (session.waitingForTokenSelection && session.movableTokenIds && session.movableTokenIds.length > 0) {
                const moveDelay = Math.floor(Math.random() * 400) + 900; // 0.9s - 1.3s natural token selection
                setTimeout(async () => {
                    try {
                        const freshDoc = await db.collection('ludoSessions').doc(roomId).get();
                        if (!freshDoc.exists) return;
                        const freshData = freshDoc.data();
                        if (freshData.status !== 'playing' || freshData.turn !== currentTurnColor || !freshData.waitingForTokenSelection) {
                            return;
                        }

                        const movableIds = freshData.movableTokenIds || [];
                        if (movableIds.length === 0) return;

                        const playerTokens = (freshData.tokens || {})[currentTurnColor] || [];
                        const steps = freshData.diceValue || 1;

                        // AI HEURISTIC: Pick the smartest token
                        let bestTokenId = movableIds[0];
                        let maxScore = -1;

                        const colorOffsets = { red: 0, blue: 13, green: 26, yellow: 39 };

                        for (const id of movableIds) {
                            const tk = playerTokens.find(t => t.id === id);
                            if (!tk) continue;
                            let score = 10;

                            // 1. Can cut opponent (+1000)
                            if (tk.position === 'start' || tk.position === 'in-play') {
                                const newPath = (tk.pathIndex || 0) + steps;
                                const absPos = (colorOffsets[currentTurnColor] + newPath) % 52;
                                if (newPath < 51 && !SAFE_ZONES.includes(absPos)) {
                                    for (const oppCol of colors) {
                                        if (oppCol === currentTurnColor) continue;
                                        const oppTokens = (freshData.tokens || {})[oppCol] || [];
                                        const oppOffset = colorOffsets[oppCol];
                                        const willCut = oppTokens.some(ot => ot.position === 'in-play' && ot.pathIndex < 51 && ((oppOffset + ot.pathIndex) % 52) === absPos);
                                        if (willCut) score += 1000;
                                    }
                                }

                                // 2. Can finish token (+500)
                                if (newPath === 56) score += 500;

                                // 3. Advance tokens closer to finish (+pathIndex)
                                score += newPath;
                            }

                            // 4. Leave home on a 6 (+200)
                            if (tk.position === 'home' && steps === 6) {
                                score += 200;
                            }

                            if (score > maxScore) {
                                maxScore = score;
                                bestTokenId = id;
                            }
                        }

                        console.log(`🤖 [Ludo Bot] Bot "${turnPlayer.username}" moving token ${bestTokenId} with dice ${steps}...`);
                        await performLudoMoveCore(roomId, bestTokenId, db, io, true, turnPlayer.id);
                    } catch (err) {
                        console.error(`[Ludo Bot] Move error for bot in ${roomId}:`, err);
                    } finally {
                        ludoActiveBotTurnLocks.delete(lockKey);
                    }
                }, moveDelay);
            }
        });
    }, err => console.error("Ludo active game monitor error:", err));
}

// --- SETUP LUDO SOCKET HANDLERS (0ms Realtime Seat Switching & In-Game Sockets) ---
function registerLudoSocketHandlers(io, socket, db, admin) {
    if (!socket) return;

    // Join Ludo room socket channel
    socket.on('ludo_join_room', (data) => {
        const { roomId } = data || {};
        if (roomId) {
            socket.join(String(roomId));
        }
    });

    // ⚡ 0ms INSTANT SOCKET SEAT TAKING / SWITCHING
    socket.on('ludo_take_seat', async (data, callback) => {
        const { roomId, seatIndex, userId, player } = data || {};
        if (!roomId || seatIndex === undefined || !userId) {
            if (callback) callback({ success: false, error: 'Missing parameters' });
            return;
        }

        try {
            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            let targetSeat = parseInt(seatIndex);

            // 1. Instantly broadcast to all clients in the room for 0ms visual feedback
            io.to(String(roomId)).emit('ludo_room_update', {
                type: 'TAKE_SEAT',
                seatIndex: targetSeat,
                player: player || { id: userId, username: 'Player', photoURL: null },
                userId
            });

            if (callback) callback({ success: true, seatIndex: targetSeat });

            // 2. Persist to Firestore in the background
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(ludoRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                const currentPlayers = { ...(d.players || {}) };
                // If seat is locked, reject
                const lockedSeats = d.lockedSeats || [];
                if (lockedSeats.includes(targetSeat)) {
                    return;
                }
                // If seat taken by another human player, abort
                if (currentPlayers[targetSeat] && currentPlayers[targetSeat].id !== userId && !currentPlayers[targetSeat].isBot) {
                    return;
                }

                // Remove user from all other seats (strictly one slot per player)
                Object.keys(currentPlayers).forEach(k => {
                    if (currentPlayers[k]?.id === userId) {
                        delete currentPlayers[k];
                    }
                });

                currentPlayers[targetSeat] = player || { id: userId, username: 'Player', photoURL: null };
                const newSeated = Array.from(new Set(Object.values(currentPlayers).map(p => p?.id).filter(Boolean)));

                t.update(ludoRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: admin.firestore.FieldValue.arrayUnion(userId)
                });
            });
        } catch (err) {
            console.error('[Ludo Socket] Take seat error:', err);
            if (callback) callback({ success: false, error: err.message });
        }
    });

    // ⚡ 0ms INSTANT SOCKET SPECTATING
    socket.on('ludo_spectate', async (data, callback) => {
        const { roomId, userId } = data || {};
        if (!roomId || !userId) {
            if (callback) callback({ success: false });
            return;
        }

        try {
            // Instantly broadcast to room
            io.to(String(roomId)).emit('ludo_room_update', {
                type: 'SPECTATE',
                userId
            });

            if (callback) callback({ success: true });

            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(ludoRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                const currentPlayers = { ...(d.players || {}) };
                Object.keys(currentPlayers).forEach(k => {
                    if (currentPlayers[k]?.id === userId) {
                        delete currentPlayers[k];
                    }
                });

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== userId);
                t.update(ludoRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: admin.firestore.FieldValue.arrayUnion(userId)
                });

                // When slot becomes vacant in pending room, wait 10s before bots start joining
                if (d.status === 'pending' && !d.password) {
                    stopLudoRoomTimers(roomId);
                    scheduleLudoBots(roomId, db, io, 10000);
                }
            });
        } catch (err) {
            console.error('[Ludo Socket] Spectate error:', err);
            if (callback) callback({ success: false });
        }
    });

    // ⚡ 0ms INSTANT SOCKET LEAVE ROOM
    socket.on('ludo_leave', async (data, callback) => {
        const { roomId, userId } = data || {};
        if (!roomId || !userId) return;

        try {
            io.to(String(roomId)).emit('ludo_room_update', {
                type: 'LEAVE',
                userId
            });

            if (callback) callback({ success: true });

            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(ludoRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                const currentPlayers = { ...(d.players || {}) };
                Object.keys(currentPlayers).forEach(k => {
                    if (currentPlayers[k]?.id === userId) {
                        delete currentPlayers[k];
                    }
                });

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== userId);
                const newPlayers = (d.playerUserIds || []).filter(id => id !== userId);

                t.update(ludoRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: newPlayers
                });

                // When slot becomes vacant in pending room, wait 10s before bots start joining
                if (d.status === 'pending' && !d.password) {
                    stopLudoRoomTimers(roomId);
                    scheduleLudoBots(roomId, db, io, 10000);
                }
            });
        } catch (err) {
            console.error('[Ludo Socket] Leave error:', err);
        }
    });

    // ⚡ HOST KICK PLAYER FROM ROOM
    socket.on('ludo_kick_player', async (data, callback) => {
        const { roomId, seatIndex, targetUserId, hostUserId } = data || {};
        if (!roomId || seatIndex === undefined || !targetUserId) {
            if (callback) callback({ success: false, error: 'Missing parameters' });
            return;
        }

        try {
            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            let kickedPlayerName = 'Player';

            await db.runTransaction(async (t) => {
                const docSnap = await t.get(ludoRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                if (hostUserId && d.hostUserId !== hostUserId) {
                    throw new Error("Only the host can kick players");
                }

                const currentPlayers = { ...(d.players || {}) };
                const playerToKick = currentPlayers[seatIndex];
                if (!playerToKick) return;

                kickedPlayerName = playerToKick.username || 'Player';
                delete currentPlayers[seatIndex];

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== targetUserId);
                let newPlayerUserIds = d.playerUserIds || [];
                if (playerToKick.isBot || ludoBotProfiles.has(targetUserId)) {
                    newPlayerUserIds = newPlayerUserIds.filter(id => id !== targetUserId);
                }

                t.update(ludoRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: newPlayerUserIds
                });
            });

            console.log(`👢 [Ludo Socket] Host kicked player "${kickedPlayerName}" (${targetUserId}) from seat ${seatIndex} in room ${roomId}.`);

            io.to(String(roomId)).emit('ludo_room_update', {
                type: 'PLAYER_KICKED',
                seatIndex: parseInt(seatIndex),
                userId: targetUserId,
                username: kickedPlayerName
            });

            // ⚡ Slot became vacant: Wait 10 seconds before bots start joining again until room gets full
            stopLudoRoomTimers(roomId);
            scheduleLudoBots(roomId, db, io, 10000);

            if (callback) callback({ success: true });
        } catch (err) {
            console.error('[Ludo Socket] Kick player error:', err);
            if (callback) callback({ success: false, error: err.message });
        }
    });

    // ⚡ SYNC AFK / AUTO MODE FOR PLAYERS
    socket.on('ludo_set_auto', async (data) => {
        const { roomId, color, isAuto } = data || {};
        if (!roomId || !color) return;
        try {
            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            const updateOp = isAuto 
                ? admin.firestore.FieldValue.arrayUnion(color)
                : admin.firestore.FieldValue.arrayRemove(color);
            await ludoRef.update({ autoPlayerColors: updateOp });
            io.to(String(roomId)).emit('ludo_game_update', {
                type: 'AUTO_MODE_CHANGED',
                color,
                isAuto: !!isAuto
            });
        } catch (err) {
            console.error('[Ludo Socket] ludo_set_auto error:', err);
        }
    });

    // ⚡ SYNC QUICK CHAT & FLOATING EMOJI REACTIONS
    socket.on('ludo_send_reaction', (data) => {
        const { roomId, userId, color, reaction, message } = data || {};
        if (!roomId) return;
        io.to(String(roomId)).emit('ludo_game_update', {
            type: 'REACTION_RECEIVED',
            userId,
            color,
            reaction,
            message
        });
    });
}

// --- SETUP LUDO HTTP ROUTES ---
function setupLudoRoutes(app, db, io, admin) {
    // 1. Initialize Bot Profiles from Firestore
    initLudoBots(db);

    // 2. Start Room Bot Monitors
    if (io) {
        monitorPendingLudoRooms(db, io);
        monitorActiveLudoGames(db, io);
    }

    /**
     * @route POST /api/ludo/roll-dice
     * @description Server-side dice rolling and turn validation.
     */
    app.post('/api/ludo/roll-dice', async (req, res) => {
        const { roomId } = req.body;
        if (!roomId) return res.status(400).json({ error: 'Missing roomId parameter' });

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Unauthorized: Missing token' });
        }

        let uid;
        try {
            const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
            uid = decoded.uid;
        } catch (e) {
            return res.status(401).json({ error: 'Unauthorized: Invalid token' });
        }

        try {
            const result = await performLudoRollCore(roomId, db, io, false, uid);
            res.json({ success: true, ...result });
        } catch (error) {
            console.error('[Ludo API] Roll error:', error.message);
            res.status(400).json({ error: error.message || 'Server error rolling dice' });
        }
    });

    /**
     * @route POST /api/ludo/move-token
     * @description Server-side token movement validation and collision detection.
     */
    app.post('/api/ludo/move-token', async (req, res) => {
        const { roomId, tokenId } = req.body;
        if (!roomId || tokenId === undefined) return res.status(400).json({ error: 'Missing parameters' });

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

        let uid;
        try {
            const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
            uid = decoded.uid;
        } catch (e) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        try {
            await performLudoMoveCore(roomId, tokenId, db, io, false, uid);
            res.json({ success: true });
        } catch (error) {
            console.error('[Ludo API] Move error:', error.message);
            res.status(error.message === "Room not found" ? 404 : 400).json({ error: error.message || 'Server error' });
        }
    });

    /**
     * @route POST /api/ludo/leave & /api/ludo/exit-game
     * @description Gracefully exit a room, pass turn, and delete room if finished or only bots remain.
     */
    app.post(['/api/ludo/leave', '/api/ludo/exit-game'], async (req, res) => {
        const { roomId, spectate } = req.body;
        if (!roomId) return res.status(400).json({ error: 'Missing roomId parameter' });

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

        let uid;
        try {
            const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
            uid = decoded.uid;
        } catch (e) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        try {
            const ludoRef = db.collection('ludoSessions').doc(String(roomId));
            let roomDeleted = false;

            await db.runTransaction(async (t) => {
                const docSnap = await t.get(ludoRef);
                if (!docSnap.exists) {
                    roomDeleted = true;
                    return;
                }
                const session = docSnap.data();

                // 1. If game was already completed, delete the room completely!
                if (session.status === 'completed') {
                    t.delete(ludoRef);
                    roomDeleted = true;
                    console.log(`🗑️ [Ludo API] Completed room ${roomId} deleted on player exit.`);
                    return;
                }

                const updates = {};
                if (!spectate) {
                    updates.playerUserIds = admin.firestore.FieldValue.arrayRemove(uid);
                }

                const players = { ...(session.players || {}) };
                const removedSeatIndices = [];
                Object.keys(players).forEach(k => {
                    if (players[k]?.id === uid) {
                        delete players[k];
                        removedSeatIndices.push(k);
                    }
                });
                
                if (removedSeatIndices.length > 0) {
                    updates.players = players;
                    updates.seatedPlayerUserIds = admin.firestore.FieldValue.arrayRemove(uid);
                    
                    const colors = ['red', 'blue', 'green', 'yellow'];
                    
                    if (session.status === 'playing') {
                        // Check remaining seated players
                        const remainingPlayers = Object.values(players).filter(Boolean);
                        const allRemainingAreBots = remainingPlayers.length === 0 || remainingPlayers.every(p => p.isBot || ludoBotProfiles.has(p.id));

                        if (allRemainingAreBots) {
                            // All remaining players are bots! Game will end and room will be totally deleted!
                            t.delete(ludoRef);
                            roomDeleted = true;
                            console.log(`🗑️ [Ludo API] Human left room ${roomId}, only bots remaining. Room deleted.`);
                            return;
                        }

                        // Otherwise, remaining human players continue playing! Abandon this player's tokens and advance turn if needed
                        const newTokens = JSON.parse(JSON.stringify(session.tokens || {}));
                        for (const seatIndex of removedSeatIndices) {
                            const color = colors[parseInt(seatIndex)];
                            if (newTokens[color]) {
                                newTokens[color] = newTokens[color].map(tk => ({ ...tk, position: 'abandoned', pathIndex: -1 }));
                            }
                            if (session.turn === color) {
                                updates.turn = getNextTurnColor(color, players, newTokens);
                                updates.diceValue = null;
                                updates.waitingForTokenSelection = false;
                                updates.movableTokenIds = [];
                            }
                        }
                        updates.tokens = newTokens;
                    }
                }

                t.update(ludoRef, updates);
            });

            if (io) {
                if (roomDeleted) {
                    io.to(String(roomId)).emit('ludo_game_update', {
                        type: 'ROOM_DELETED',
                        roomId
                    });
                } else {
                    io.to(String(roomId)).emit('ludo_room_update', {
                        type: spectate ? 'SPECTATE' : 'LEAVE',
                        userId: uid
                    });
                    io.to(String(roomId)).emit('ludo_game_update', {
                        type: 'PLAYER_LEFT',
                        userId: uid
                    });
                }
            }

            res.json({ success: true, roomDeleted });
        } catch (error) {
            console.error('[Ludo API] Leave error:', error);
            res.status(500).json({ error: 'Server error' });
        }
    });

    /**
     * @route POST /api/ludo/join
     * @description Join room and verify password securely.
     */
    app.post('/api/ludo/join', async (req, res) => {
        const { roomId, password } = req.body;
        if (!roomId) return res.status(400).json({ error: 'Missing roomId' });

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

        let uid;
        try {
            const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
            uid = decoded.uid;
        } catch (e) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        try {
            const roomRef = db.collection('ludoSessions').doc(String(roomId));
            const docSnap = await roomRef.get();
            if (!docSnap.exists) return res.status(404).json({ error: 'Room not found' });
            const data = docSnap.data();

            if (data.gameType !== 'Ludo') return res.status(400).json({ error: 'Not a Ludo room' });
            if (data.status === 'deleted') return res.status(400).json({ error: 'Room deleted' });

            if (data.password && data.password !== password) {
                return res.status(403).json({ error: 'Incorrect password' });
            }

            const isSeated = (data.seatedPlayerUserIds || []).includes(uid);
            const currentPlayers = data.playerUserIds || [];
            if (!currentPlayers.includes(uid)) {
                await roomRef.update({ playerUserIds: admin.firestore.FieldValue.arrayUnion(uid) });
            }

            // If game is in progress and player is a seated player reconnecting (e.g. from AFK/crash):
            if (data.status === 'playing' && isSeated) {
                // Find their color
                const colors = ['red', 'blue', 'green', 'yellow'];
                const seatIndex = Object.keys(data.players || {}).find(k => data.players[k]?.id === uid);
                const playerColor = seatIndex !== undefined ? colors[parseInt(seatIndex)] : null;
                
                // Cancel their auto-move mode immediately!
                if (playerColor && (data.autoPlayerColors || []).includes(playerColor)) {
                    await roomRef.update({
                        autoPlayerColors: admin.firestore.FieldValue.arrayRemove(playerColor)
                    });
                    if (io) {
                        io.to(String(roomId)).emit('ludo_game_update', {
                            type: 'AUTO_MODE_CHANGED',
                            color: playerColor,
                            isAuto: false
                        });
                    }
                }

                return res.json({ 
                    success: true, 
                    roomId, 
                    status: data.status, 
                    isSeated: true,
                    redirectTo: 'board' 
                });
            }

            res.json({ 
                success: true, 
                roomId, 
                status: data.status, 
                isSeated, 
                redirectTo: data.status === 'playing' ? (isSeated ? 'board' : 'spectate') : 'room' 
            });
        } catch (error) {
            console.error('[Ludo API] Join error:', error);
            res.status(500).json({ error: 'Server error' });
        }
    });
}

module.exports = { 
    setupLudoRoutes,
    registerLudoSocketHandlers,
    stopLudoRoomTimers
};
