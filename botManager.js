const botProfiles = new Map();     
const availableBots = new Set();   
const activeBots = new Map();      
const roomIntervals = new Map();   
const roomTimeouts = new Map();    
const evacuatingRooms = new Set(); // Tracks rooms where bots are currently leaving

// --- IN-MEMORY ROOM STALL & MAX-WAIT TIMER STATE ---
const roomStallStates = new Map();
// roomId => {
//   maxWaitTimerId: Timeout | null,
//   maxWaitExpiresAt: number,
//   isMaxWaitExpired: boolean,
//   stallBotId: string | null,
//   botExitTimers: Map<botId, Timeout>,
//   botReadyTimeouts: Map<botId, Timeout>,
//   lastAnnouncedFull: number,
//   recentlyExitedBots: string[]
// }

const chatMessages = [
    "mai abhi bol nahi sakti mom hai pass me",
    "jaldi start karo",
    "koi mic on karo",
    "start karo na yar",
    "hello",
    "koi hai?"
];

const emotes = [
    "/emogis/heart.gif",
    "/emogis/laugh.gif",
    "/emogis/wave.gif",
    "/emogis/party.gif",
    "/emogis/kiss.gif",
    "/emogis/fire.gif",
    "/emogis/clown.gif",
    "/emogis/thinking.gif",
    "/emogis/LMAO.gif",
    "/emogis/specs.gif",
    "/emogis/Money.gif"
];

function isBot(userId) {
    return botProfiles.has(userId);
}

function getOrCreateRoomStallState(roomId) {
    if (!roomStallStates.has(roomId)) {
        roomStallStates.set(roomId, {
            maxWaitTimerId: null,
            maxWaitExpiresAt: 0,
            isMaxWaitExpired: false,
            isStartingGame: false,
            stallBotId: null,
            stallCountdownId: null,
            rejoinTimeouts: new Map(), // seatKey => Timeout
            botExitTimers: new Map(),
            botReadyTimeouts: new Map(),
            lastAnnouncedFull: 0,
            recentlyExitedBots: []
        });
    }
    return roomStallStates.get(roomId);
}

function stopStallLoop(roomId) {
    const state = roomStallStates.get(roomId);
    if (!state) return;
    if (state.stallCountdownId) {
        clearTimeout(state.stallCountdownId);
        state.stallCountdownId = null;
    }
    if (state.rejoinTimeouts) {
        state.rejoinTimeouts.forEach(tid => clearTimeout(tid));
        state.rejoinTimeouts.clear();
    }
    if (state.botExitTimers) {
        state.botExitTimers.forEach(tid => clearTimeout(tid));
        state.botExitTimers.clear();
    }
    if (state.botReadyTimeouts) {
        state.botReadyTimeouts.forEach(tid => clearTimeout(tid));
        state.botReadyTimeouts.clear();
    }
}

function stopReadyBotRotation(roomId) {
    const state = roomStallStates.get(roomId);
    if (!state) return;
    if (state.botExitTimers) {
        state.botExitTimers.forEach(tid => clearTimeout(tid));
        state.botExitTimers.clear();
    }
}

function stopRoomTimers(roomId) {
    if (roomTimeouts.has(roomId)) clearTimeout(roomTimeouts.get(roomId));
    if (roomIntervals.has(roomId)) clearInterval(roomIntervals.get(roomId));
    roomTimeouts.delete(roomId);
    roomIntervals.delete(roomId);
}

function cleanUpRoomStallState(roomId) {
    stopRoomTimers(roomId);
    const state = roomStallStates.get(roomId);
    if (state) {
        if (state.maxWaitTimerId) clearTimeout(state.maxWaitTimerId);
        if (state.stallCountdownId) clearTimeout(state.stallCountdownId);
        if (state.rejoinTimeouts) {
            state.rejoinTimeouts.forEach(tid => clearTimeout(tid));
            state.rejoinTimeouts.clear();
        }
        if (state.botExitTimers) {
            state.botExitTimers.forEach(tid => clearTimeout(tid));
            state.botExitTimers.clear();
        }
        if (state.botReadyTimeouts) {
            state.botReadyTimeouts.forEach(tid => clearTimeout(tid));
            state.botReadyTimeouts.clear();
        }
        roomStallStates.delete(roomId);
    }
}

function handleBotEvicted(botId, roomId) {
    if (activeBots.has(botId)) {
        activeBots.delete(botId);
        availableBots.add(botId);
    }
    const state = roomStallStates.get(roomId);
    if (state) {
        if (state.botExitTimers && state.botExitTimers.has(botId)) {
            clearTimeout(state.botExitTimers.get(botId));
            state.botExitTimers.delete(botId);
        }
        if (state.botReadyTimeouts && state.botReadyTimeouts.has(botId)) {
            clearTimeout(state.botReadyTimeouts.get(botId));
            state.botReadyTimeouts.delete(botId);
        }
        if (!state.recentlyExitedBots) state.recentlyExitedBots = [];
        state.recentlyExitedBots.push(botId);
        if (state.recentlyExitedBots.length > 8) state.recentlyExitedBots.shift();

        if (state.stallBotId === botId) {
            state.stallBotId = null;
            if (state.stallCountdownId) {
                clearTimeout(state.stallCountdownId);
                state.stallCountdownId = null;
            }
        }
    }
}

// --- ATOMIC BOT SEATING (Guarantees room never exceeds maxPlayers) ---
async function seatBotInRoom(roomId, preferredSeat, preferredBotId, io, db, admin) {
    if (availableBots.size === 0 || evacuatingRooms.has(roomId)) return null;

    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        let seatedBotId = null;
        let assignedSeat = null;
        let playerInfo = null;

        await db.runTransaction(async (t) => {
            const freshDoc = await t.get(sessionRef);
            if (!freshDoc.exists) return;
            const d = freshDoc.data();
            if (d.status !== 'pending' || d.password) return;

            const maxPlayers = d.maxPlayers || 6;
            const players = d.players || {};
            const currentSeated = Object.keys(players)
                .map(k => players[k]?.id)
                .filter(Boolean);

            // HARD CAPACITY LIMIT: Never allow more than maxPlayers (6) seated!
            if (currentSeated.length >= maxPlayers) {
                console.log(`⚠️ [Bot Join] Room ${roomId} already full (${currentSeated.length}/${maxPlayers}). Join aborted.`);
                return;
            }

            // Find an unoccupied seat
            let targetSeat = null;
            if (preferredSeat !== undefined && !players[preferredSeat] && preferredSeat >= 0 && preferredSeat < maxPlayers) {
                targetSeat = preferredSeat;
            } else {
                for (let i = 0; i < maxPlayers; i++) {
                    if (!players[i]) {
                        targetSeat = i;
                        break;
                    }
                }
            }

            if (targetSeat === null) return;

            const state = roomStallStates.get(roomId);
            const recentlyExited = state?.recentlyExitedBots || [];

            let candidates = Array.from(availableBots).filter(id => 
                !currentSeated.includes(id) && 
                !recentlyExited.includes(id)
            );

            if (candidates.length === 0) {
                candidates = Array.from(availableBots).filter(id => !currentSeated.includes(id));
            }

            if (candidates.length === 0) return;

            const botId = (preferredBotId && candidates.includes(preferredBotId))
                ? preferredBotId
                : candidates[Math.floor(Math.random() * candidates.length)];

            const botData = botProfiles.get(botId);

            playerInfo = {
                id: botId,
                username: botData?.username || `Player_${Math.floor(Math.random() * 9999)}`,
                photoURL: botData?.photoURL || `https://i.pravatar.cc/150?u=${botId}`,
                ready: false
            };

            availableBots.delete(botId);
            activeBots.set(botId, roomId);

            seatedBotId = botId;
            assignedSeat = targetSeat;

            // Recalculate clean array of seated IDs (max 6, no duplicates)
            const newSeatedList = [...new Set([...currentSeated, botId])].slice(0, maxPlayers);

            t.update(sessionRef, {
                [`players.${targetSeat}`]: playerInfo,
                seatedPlayerUserIds: newSeatedList,
                playerUserIds: admin.firestore.FieldValue.arrayUnion(botId),
                emptySeats: Math.max(0, maxPlayers - newSeatedList.length)
            });
        });

        if (seatedBotId && assignedSeat !== null && playerInfo) {
            io.to(roomId).emit("room_update_received", { 
                type: 'TAKE_SEAT', 
                seatIndex: parseInt(assignedSeat), 
                player: playerInfo, 
                userId: seatedBotId 
            });

            io.to(roomId).emit("receive_message", {
                id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                roomId,
                senderUserId: 'system',
                messageText: `🔔 ${playerInfo.username} has entered the room.`,
                sentAt: Date.now(),
                isSystem: true
            });

            simulateBotChatAndEmote(roomId, seatedBotId, io, db, admin);
            return { botId: seatedBotId, seatIndex: assignedSeat };
        }
    } catch (e) {
        console.error("seatBotInRoom Error:", e);
    }
    return null;
}

// Dynamic Room Wait Timer:
// How long the room stalls/rotates replacement bots waiting for real players before forcing game start.
// CRITICAL: The main room timer will NOT reset when bots exit and join!
function updateRoomMaxWaitTimer(roomId, realPlayerCount, io, db, admin, processToggleReady) {
    const state = getOrCreateRoomStallState(roomId);
    if (state.isMaxWaitExpired || state.maxWaitTimerId) return;

    let targetDurationSec = 60;
    if (realPlayerCount >= 4) {
        targetDurationSec = 20; // 4+ real players: 20s
    } else if (realPlayerCount === 3) {
        targetDurationSec = 35; // 3 real players: 35s
    } else {
        targetDurationSec = 60; // 1-2 real players: 60s
    }

    state.maxWaitExpiresAt = Date.now() + (targetDurationSec * 1000);
    state.maxWaitTimerId = setTimeout(async () => {
        state.maxWaitTimerId = null;
        state.isMaxWaitExpired = true;
        console.log(`⏰ [Bot Stall] Main room wait timer expired for room ${roomId}. Stopping all joins and readying up all bots to start the game!`);

        // STOP all room join intervals and timers immediately!
        stopRoomTimers(roomId);

        // Cancel all pending timeouts so no bot leaves or extra bot joins
        if (state.stallCountdownId) {
            clearTimeout(state.stallCountdownId);
            state.stallCountdownId = null;
        }
        if (state.rejoinTimeouts) {
            state.rejoinTimeouts.forEach(tid => clearTimeout(tid));
            state.rejoinTimeouts.clear();
        }
        if (state.botExitTimers) {
            state.botExitTimers.forEach(tid => clearTimeout(tid));
            state.botExitTimers.clear();
        }
        if (state.botReadyTimeouts) {
            state.botReadyTimeouts.forEach(tid => clearTimeout(tid));
            state.botReadyTimeouts.clear();
        }

        // Ready up all bots to start the game!
        await evaluateRoomState(roomId, io, db, admin, processToggleReady);
    }, targetDurationSec * 1000);
}

// --- CORE MATCHMAKING & STALL COORDINATOR ---
async function evaluateRoomState(roomId, io, db, admin, processToggleReady) {
    if (evacuatingRooms.has(roomId)) return;

    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        const doc = await sessionRef.get();
        if (!doc.exists) {
            stopRoomTimers(roomId);
            cleanUpRoomStallState(roomId);
            return;
        }
        const d = doc.data();

        if (d.status !== 'pending' || d.password) {
            stopRoomTimers(roomId);
            cleanUpRoomStallState(roomId);
            return;
        }

        const maxPlayers = d.maxPlayers || 6;
        const currentPlayersMap = d.players || {};
        const seatedIds = Object.keys(currentPlayersMap).map(k => currentPlayersMap[k]?.id).filter(Boolean);
        const realPlayerIds = seatedIds.filter(id => !botProfiles.has(id));

        // 1. Safety check: If no real human is seated, evacuate bots
        if (realPlayerIds.length === 0) {
            checkAndEvacuateBots(roomId, io, db, admin);
            return;
        }

        const botPlayerIds = seatedIds.filter(id => botProfiles.has(id));
        const readyPlayers = d.readyPlayers || [];

        // Update/ensure Main Room Wait Timer is running (NEVER resets while pending)
        updateRoomMaxWaitTimer(roomId, realPlayerIds.length, io, db, admin, processToggleReady);
        const state = getOrCreateRoomStallState(roomId);

        // If the room is completely full of real humans (all 6 seats filled by real humans), no bot stall is needed
        if (seatedIds.length >= maxPlayers && botPlayerIds.length === 0) {
            cleanUpRoomStallState(roomId);
            return;
        }

        const isRoomFull = seatedIds.length >= maxPlayers;
        const unreadyRealPlayers = realPlayerIds.filter(id => !readyPlayers.includes(id));

        // --- ENDING 1: 4 or more real players seated and all are ready -> start immediately ---
        if (realPlayerIds.length >= 4 && unreadyRealPlayers.length === 0) {
            stopRoomTimers(roomId);
            if (state.stallCountdownId) {
                clearTimeout(state.stallCountdownId);
                state.stallCountdownId = null;
            }
            if (state.rejoinTimeouts) {
                state.rejoinTimeouts.forEach(tid => clearTimeout(tid));
                state.rejoinTimeouts.clear();
            }
            if (state.botExitTimers) {
                state.botExitTimers.forEach(tid => clearTimeout(tid));
                state.botExitTimers.clear();
            }
            if (state.botReadyTimeouts) {
                state.botReadyTimeouts.forEach(tid => clearTimeout(tid));
                state.botReadyTimeouts.clear();
            }
            for (const bId of botPlayerIds) {
                if (!readyPlayers.includes(bId)) {
                    await processToggleReady(roomId, bId, true, io, db, admin);
                }
            }
            return;
        }

        // --- ENDING 2: Main room timer expired -> Ready up ALL bots to start the game! ---
        if (state.isMaxWaitExpired) {
            if (state.isStartingGame) return;
            state.isStartingGame = true;

            stopRoomTimers(roomId);
            if (state.stallCountdownId) {
                clearTimeout(state.stallCountdownId);
                state.stallCountdownId = null;
            }
            if (state.rejoinTimeouts) {
                state.rejoinTimeouts.forEach(tid => clearTimeout(tid));
                state.rejoinTimeouts.clear();
            }
            if (state.botExitTimers) {
                state.botExitTimers.forEach(tid => clearTimeout(tid));
                state.botExitTimers.clear();
            }
            if (state.botReadyTimeouts) {
                state.botReadyTimeouts.forEach(tid => clearTimeout(tid));
                state.botReadyTimeouts.clear();
            }

            // Lift any real player who is STILL unready after the 60s main wait so the game is not blocked
            for (const realId of unreadyRealPlayers) {
                const seatK = Object.keys(currentPlayersMap).find(k => currentPlayersMap[k]?.id === realId);
                if (seatK !== undefined) {
                    try {
                        await db.runTransaction(async (t) => {
                            const fresh = await t.get(sessionRef);
                            if (!fresh.exists) return;
                            t.update(sessionRef, {
                                [`players.${seatK}`]: admin.firestore.FieldValue.delete(),
                                seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(realId),
                                playerUserIds: admin.firestore.FieldValue.arrayUnion(realId),
                                emptySeats: admin.firestore.FieldValue.increment(1)
                            });
                        });
                        io.to(roomId).emit("room_update_received", { type: 'LIFT_UP', seatIndex: parseInt(seatK), userId: realId });
                    } catch (e) {
                        console.error("Error lifting unready human on max wait:", e);
                    }
                }
            }

            // If empty seats exist, seat replacement bots atomically so room has maxPlayers (6)
            let currentCount = seatedIds.length - unreadyRealPlayers.length;
            while (currentCount < maxPlayers && availableBots.size > 0) {
                const res = await seatBotInRoom(roomId, undefined, undefined, io, db, admin);
                if (!res) break;
                currentCount++;
            }

            // Fetch fresh room document after seating
            const freshDoc = await sessionRef.get();
            if (!freshDoc.exists) {
                state.isStartingGame = false;
                return;
            }
            const freshData = freshDoc.data();
            if (freshData.status !== 'pending') {
                state.isStartingGame = false;
                return;
            }

            const freshPlayersMap = freshData.players || {};
            const freshBotIds = Object.keys(freshPlayersMap)
                .map(k => freshPlayersMap[k]?.id)
                .filter(id => id && botProfiles.has(id));
            const freshReadyPlayers = freshData.readyPlayers || [];

            // Ready up EVERY bot in the room (including the stall bot!)
            for (const bId of freshBotIds) {
                if (!freshReadyPlayers.includes(bId)) {
                    await processToggleReady(roomId, bId, true, io, db, admin);
                }
            }
            state.isStartingGame = false;
            return;
        }

        // --- ROOM WAITING: EXACTLY 1 BOT STAYS UNREADY AS STALL BOT ---
        // Designate or preserve exactly 1 bot as the stall bot (stays unready)
        let stallBotId = state.stallBotId;
        if (botPlayerIds.length > 0) {
            if (!stallBotId || !botPlayerIds.includes(stallBotId)) {
                const unreadyBots = botPlayerIds.filter(id => !readyPlayers.includes(id));
                if (unreadyBots.length > 0) {
                    stallBotId = unreadyBots[unreadyBots.length - 1];
                } else {
                    stallBotId = botPlayerIds[botPlayerIds.length - 1];
                    if (readyPlayers.includes(stallBotId)) {
                        await processToggleReady(roomId, stallBotId, false, io, db, admin);
                    }
                }
                state.stallBotId = stallBotId;
            }

            // Stall bot NEVER gets ready while timer is active and NEVER uses the 20-30s ready bot exit
            if (stallBotId && state.botExitTimers.has(stallBotId)) {
                clearTimeout(state.botExitTimers.get(stallBotId));
                state.botExitTimers.delete(stallBotId);
            }
            if (stallBotId && state.botReadyTimeouts.has(stallBotId)) {
                clearTimeout(state.botReadyTimeouts.get(stallBotId));
                state.botReadyTimeouts.delete(stallBotId);
            }
        }

        // --- CASE 1: ROOM IS NOT FULL YET (< 6/6) ---
        if (!isRoomFull) {
            // 15s timer is not active on client when room is not full, so clear stall countdown
            if (state.stallCountdownId) {
                clearTimeout(state.stallCountdownId);
                state.stallCountdownId = null;
            }

            // Stagger readying for already seated non-stall bots (1-2s gap)
            if (botPlayerIds.length > 0) {
                scheduleBotsToGetReady(roomId, botPlayerIds, stallBotId, readyPlayers, io, db, admin, processToggleReady);
            }

            // Keep bot join interval running to fill seats
            if (!roomIntervals.has(roomId) && !roomTimeouts.has(roomId)) {
                scheduleBotJoin(roomId, io, db, admin, processToggleReady);
            }
            return;
        }

        // --- CASE 2: ROOM IS 6/6 FULL ---
        // Room is full, stop join interval
        stopRoomTimers(roomId);

        // Announce room full when all seats are taken
        const now = Date.now();
        if (!state.lastAnnouncedFull || now - state.lastAnnouncedFull > 12000) {
            state.lastAnnouncedFull = now;
            io.to(roomId).emit("receive_message", {
                id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                roomId,
                senderUserId: 'system',
                messageText: `🔔 Nyayadheesh: The room is full, please get ready!`,
                sentAt: Date.now(),
                isSystem: true
            });
        }

        // --- STAGGERED READYING FOR BOTS (1-2s gap between each bot) ---
        scheduleBotsToGetReady(roomId, botPlayerIds, stallBotId, readyPlayers, io, db, admin, processToggleReady);

        // --- ROTATE READY BOTS (EXCEPT STALL BOT) AFTER 20-30s ---
        const readyBots = botPlayerIds.filter(id => id !== stallBotId && readyPlayers.includes(id));
        for (const rbId of readyBots) {
            if (!state.isMaxWaitExpired && !state.botExitTimers.has(rbId)) {
                scheduleBotExit(roomId, rbId, io, db, admin, processToggleReady);
            }
        }

        // --- 15-SECOND STALL BOT COUNTDOWN ---
        // When 5 to 2 seconds remain on the 15-second countdown on screen (~10s to 13s elapsed):
        // Stall bot exits to reset that timer!
        // When main room timer expires, stall bot gets ready instead of exiting!
        if (!state.isMaxWaitExpired) {
            startBotStallCountdown(roomId, stallBotId, io, db, admin, processToggleReady);
        }

    } catch (e) {
        console.error("evaluateRoomState Error:", e);
    }
}

// --- STAGGERED READYING OF BOTS ---
// Staggers ready clicks so there is a 1 to 2 second difference between each bot getting ready
function scheduleBotsToGetReady(roomId, botPlayerIds, stallBotId, readyPlayers, io, db, admin, processToggleReady) {
    const state = getOrCreateRoomStallState(roomId);
    if (state.isMaxWaitExpired) return;

    const botsToReady = botPlayerIds.filter(id => id !== stallBotId && !readyPlayers.includes(id));
    if (botsToReady.length === 0) return;

    let delayAccumulator = 0;
    botsToReady.forEach((bId) => {
        if (state.botReadyTimeouts.has(bId)) return; // Already scheduled

        // 1 to 2 seconds difference between each bot
        const stepDelay = Math.floor(Math.random() * 1000) + 1000; // 1000ms - 2000ms
        delayAccumulator += stepDelay;
        const targetDelay = delayAccumulator;

        const timerId = setTimeout(async () => {
            state.botReadyTimeouts.delete(bId);
            if (evacuatingRooms.has(roomId)) return;

            try {
                const sessionRef = db.collection('gameSessions').doc(roomId);
                const doc = await sessionRef.get();
                if (!doc.exists) return;
                const d = doc.data();
                if (d.status !== 'pending') return;

                const players = d.players || {};
                const seated = Object.keys(players).map(k => players[k]?.id).filter(Boolean);
                if (!seated.includes(bId)) return;

                console.log(`✅ [Bot Ready] Bot ${bId} getting ready (staggered) in room ${roomId}.`);
                await processToggleReady(roomId, bId, true, io, db, admin);

                // Now that this bot is ready, schedule its 20-30s exit timer if game has not started
                if (!state.isMaxWaitExpired && bId !== state.stallBotId) {
                    scheduleBotExit(roomId, bId, io, db, admin, processToggleReady);
                }
            } catch (err) {
                console.error("Error readying bot:", bId, err);
            }
        }, targetDelay);

        state.botReadyTimeouts.set(bId, timerId);
    });
}

// --- READY BOT ROTATION (20 to 30 Seconds, Varied, Stall Bot Excluded) ---
// When game does not start, ready bots exit between 20 to 30 seconds (not all at once)
// Their seat is replaced by a new bot in 1-2s, and the new bot gets ready in 1-2s
function scheduleBotExit(roomId, botId, io, db, admin, processToggleReady) {
    const state = getOrCreateRoomStallState(roomId);
    if (!state || state.isMaxWaitExpired) return;
    if (botId === state.stallBotId) return; // Stall bot NEVER exits here!
    if (state.botExitTimers.has(botId)) return; // Already scheduled

    // "after 20 seconds all of will not exit at exat same 20 seconds times time may very between 20 to 30 seconds"
    const exitDelayMs = Math.floor(Math.random() * 10000) + 20000; // 20s - 30s

    const timerId = setTimeout(async () => {
        state.botExitTimers.delete(botId);
        if (evacuatingRooms.has(roomId)) return;
        if (state.isMaxWaitExpired) return; // Main room timer expired; game will start, do not exit!
        if (botId === state.stallBotId) return; // Stall bot never exits here!

        try {
            const sessionRef = db.collection('gameSessions').doc(roomId);
            const doc = await sessionRef.get();
            if (!doc.exists) return;
            const d = doc.data();
            if (d.status !== 'pending' || d.password) return;

            const playersMap = d.players || {};
            const seatedIds = Object.keys(playersMap).map(k => playersMap[k]?.id).filter(Boolean);
            const realIds = seatedIds.filter(id => !botProfiles.has(id));
            if (realIds.length === 0) return; // Real players left; handled by evacuation

            if (!seatedIds.includes(botId)) return; // Bot already left

            const seatKey = Object.keys(playersMap).find(k => playersMap[k]?.id === botId);
            if (seatKey === undefined) return;

            console.log(`🚪 [Bot Rotation] Ready bot ${botId} exiting seat ${seatKey} after ${Math.round(exitDelayMs / 1000)}s in room ${roomId}.`);

            // 1. Ready bot leaves the room in an atomic transaction
            await db.runTransaction(async (t) => {
                const fresh = await t.get(sessionRef);
                if (!fresh.exists) return;
                const fd = fresh.data();
                if (fd.status !== 'pending') return;

                const players = fd.players || {};
                const currentSeated = Object.keys(players)
                    .map(k => players[k]?.id)
                    .filter(Boolean)
                    .filter(id => id !== botId);

                t.update(sessionRef, {
                    [`players.${seatKey}`]: admin.firestore.FieldValue.delete(),
                    playerUserIds: admin.firestore.FieldValue.arrayRemove(botId),
                    seatedPlayerUserIds: currentSeated,
                    readyPlayers: admin.firestore.FieldValue.arrayRemove(botId),
                    emptySeats: Math.max(0, (fd.maxPlayers || 6) - currentSeated.length)
                });
                io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: parseInt(seatKey), userId: botId });

                const botData = botProfiles.get(botId);
                io.to(roomId).emit("receive_message", {
                    id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                    roomId,
                    senderUserId: 'system',
                    messageText: `🔔 ${botData?.username || 'A player'} has left the room.`,
                    sentAt: Date.now(),
                    isSystem: true
                });
            });

            activeBots.delete(botId);
            availableBots.add(botId);

            if (!state.recentlyExitedBots) state.recentlyExitedBots = [];
            state.recentlyExitedBots.push(botId);
            if (state.recentlyExitedBots.length > 8) state.recentlyExitedBots.shift();

            // 2. Schedule replacement in 1-2s
            const rejoinDelay = Math.floor(Math.random() * 1000) + 1000; // 1s - 2s
            const rejoinTimerId = setTimeout(async () => {
                state.rejoinTimeouts?.delete(seatKey);
                if (evacuatingRooms.has(roomId) || state.isMaxWaitExpired) return;

                const res = await seatBotInRoom(roomId, parseInt(seatKey), undefined, io, db, admin);
                if (!res) return;

                const { botId: newBotId } = res;

                // New bot gets ready in 1-2s
                const readyDelay = Math.floor(Math.random() * 1000) + 1000;
                setTimeout(async () => {
                    if (evacuatingRooms.has(roomId)) return;
                    const checkDoc = await sessionRef.get();
                    if (!checkDoc.exists || checkDoc.data().status !== 'pending') return;

                    console.log(`✅ [Bot Rotation] Replacement bot ${newBotId} getting ready after ${readyDelay}ms in room ${roomId}.`);
                    await processToggleReady(roomId, newBotId, true, io, db, admin);

                    if (!state.isMaxWaitExpired) {
                        scheduleBotExit(roomId, newBotId, io, db, admin, processToggleReady);
                    }
                }, readyDelay);
            }, rejoinDelay);

            if (!state.rejoinTimeouts) state.rejoinTimeouts = new Map();
            state.rejoinTimeouts.set(seatKey, rejoinTimerId);

        } catch (err) {
            console.error("Error in scheduleBotExit timer:", err);
        }
    }, exitDelayMs);

    state.botExitTimers.set(botId, timerId);
}

// --- 15-SECOND STALL BOT COUNTDOWN ---
// When 5 to 2 seconds remain on the 15-second countdown timer on screen (~10s to 13s elapsed):
// - If main room wait timer ended: stall bot GETS READY to start the game!
// - If main room wait timer has not ended: stall bot leaves room to reset 15s timer, and new replacement bot enters!
function startBotStallCountdown(roomId, stallBotId, io, db, admin, processToggleReady) {
    const state = getOrCreateRoomStallState(roomId);
    if (!state || state.isMaxWaitExpired) return;
    if (state.stallCountdownId) return; // Already running for this 15s timer cycle

    state.stallBotId = stallBotId;

    // Leave when 5 to 2 seconds are remaining on the 15-second countdown (~10s to 13s elapsed)
    const leaveDelayMs = Math.floor(Math.random() * 3000) + 10000; // 10,000ms - 13,000ms

    state.stallCountdownId = setTimeout(async () => {
        state.stallCountdownId = null;
        if (evacuatingRooms.has(roomId)) return;

        // When main room timer ended, instead of exiting, stall bot gets ready to start game!
        if (state.isMaxWaitExpired) {
            console.log(`⏰ [Bot Stall] Main room timer expired! Stall bot ${stallBotId} getting ready to start game!`);
            await processToggleReady(roomId, stallBotId, true, io, db, admin);
            return;
        }

        try {
            const sessionRef = db.collection('gameSessions').doc(roomId);
            const doc = await sessionRef.get();
            if (!doc.exists) return;
            const d = doc.data();
            if (d.status !== 'pending' || d.password) return;

            const playersMap = d.players || {};
            const seatedIds = Object.keys(playersMap).map(k => playersMap[k]?.id).filter(Boolean);
            const realIds = seatedIds.filter(id => !botProfiles.has(id));
            if (realIds.length === 0) return;

            if (!seatedIds.includes(stallBotId)) return;

            const seatKey = Object.keys(playersMap).find(k => playersMap[k]?.id === stallBotId);
            if (seatKey === undefined) return;

            console.log(`🚪 [Bot Stall] 15s countdown has 5-2s remaining (~${Math.round(leaveDelayMs/1000)}s elapsed). Stall bot ${stallBotId} exiting to reset 15s timer in room ${roomId}.`);

            // 1. Stall Bot leaves the room (Room becomes 5/6, 15s timer resets on client)
            await db.runTransaction(async (t) => {
                const fresh = await t.get(sessionRef);
                if (!fresh.exists) return;
                const fd = fresh.data();
                if (fd.status !== 'pending') return;

                const players = fd.players || {};
                const currentSeated = Object.keys(players)
                    .map(k => players[k]?.id)
                    .filter(Boolean)
                    .filter(id => id !== stallBotId);

                t.update(sessionRef, {
                    [`players.${seatKey}`]: admin.firestore.FieldValue.delete(),
                    playerUserIds: admin.firestore.FieldValue.arrayRemove(stallBotId),
                    seatedPlayerUserIds: currentSeated,
                    readyPlayers: admin.firestore.FieldValue.arrayRemove(stallBotId),
                    emptySeats: Math.max(0, (fd.maxPlayers || 6) - currentSeated.length)
                });
                io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: parseInt(seatKey), userId: stallBotId });

                const stallBotData = botProfiles.get(stallBotId);
                io.to(roomId).emit("receive_message", {
                    id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                    roomId,
                    senderUserId: 'system',
                    messageText: `🔔 ${stallBotData?.username || 'A player'} has left the room.`,
                    sentAt: Date.now(),
                    isSystem: true
                });
            });

            activeBots.delete(stallBotId);
            availableBots.add(stallBotId);
            state.stallBotId = null;

            if (!state.recentlyExitedBots) state.recentlyExitedBots = [];
            state.recentlyExitedBots.push(stallBotId);
            if (state.recentlyExitedBots.length > 8) state.recentlyExitedBots.shift();

            // 2. Wait 1 to 2 seconds, then drop a new replacement bot into the empty seat
            const rejoinDelay = Math.floor(Math.random() * 1000) + 1000; // 1s - 2s
            const rejoinTimerId = setTimeout(async () => {
                state.rejoinTimeouts?.delete(seatKey);
                if (evacuatingRooms.has(roomId) || state.isMaxWaitExpired) return;

                const res = await seatBotInRoom(roomId, parseInt(seatKey), undefined, io, db, admin);
                if (!res) return;

                const { botId: newBotId } = res;

                // Announce room full to restart client 15s timer
                io.to(roomId).emit("receive_message", {
                    id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                    roomId,
                    senderUserId: 'system',
                    messageText: `🔔 Nyayadheesh: The room is full, please get ready!`,
                    sentAt: Date.now(),
                    isSystem: true
                });

                // If room wait timer expired while joining:
                if (state.isMaxWaitExpired) {
                    setTimeout(async () => {
                        await processToggleReady(roomId, newBotId, true, io, db, admin);
                    }, 1000);
                } else {
                    // Continue the stall countdown with this new unready bot
                    state.stallBotId = newBotId;
                    startBotStallCountdown(roomId, newBotId, io, db, admin, processToggleReady);
                }
            }, rejoinDelay);

            if (!state.rejoinTimeouts) state.rejoinTimeouts = new Map();
            state.rejoinTimeouts.set(seatKey, rejoinTimerId);

        } catch (err) {
            console.error("Error in stall bot countdown:", err);
        }
    }, leaveDelayMs);
}

// --- UNREADY HUMAN TIMEOUT DROP-IN (Within 1 Second) ---
async function handleUnreadyPlayerLifted(roomId, io, db, admin, processToggleReady) {
    if (evacuatingRooms.has(roomId)) return;
    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        const doc = await sessionRef.get();
        if (!doc.exists) return;
        const d = doc.data();
        if (d.status !== 'pending' || d.emptySeats <= 0) return;

        const seatedIds = d.seatedPlayerUserIds || [];
        const hasRealPlayers = seatedIds.some(id => !botProfiles.has(id));
        if (!hasRealPlayers) {
            checkAndEvacuateBots(roomId, io, db, admin);
            return;
        }

        // Drop a replacement bot into that empty seat within 1 second!
        setTimeout(async () => {
            await seatBotInRoom(roomId, undefined, undefined, io, db, admin);
            evaluateRoomState(roomId, io, db, admin, processToggleReady);
        }, 1000);
    } catch (e) {
        console.error("handleUnreadyPlayerLifted Error:", e);
    }
}

function monitorPendingRoomsForBots(io, db, admin, processToggleReady) {
    if (!io || !admin || !processToggleReady) return;
    db.collection('gameSessions').where('status', '==', 'pending').onSnapshot((snapshot) => {
        snapshot.forEach((doc) => {
            const d = doc.data();
            const roomId = doc.id;
            
            const currentPlayersMap = d.players || {};
            const seatedIds = d.seatedPlayerUserIds || [];

            // 1. If room is LOCKED with a password, stop joins and evacuate existing seated bots one by one!
            if (d.password) {
                stopRoomTimers(roomId);
                if (!evacuatingRooms.has(roomId)) {
                    const botsInLockedRoom = [];
                    Object.keys(currentPlayersMap).forEach(seatKey => {
                        const p = currentPlayersMap[seatKey];
                        if (p && p.id && botProfiles.has(p.id)) {
                            botsInLockedRoom.push({ id: p.id, seatIndex: parseInt(seatKey) });
                        }
                    });

                    if (botsInLockedRoom.length > 0) {
                        evacuatingRooms.add(roomId);
                        (async () => {
                            for (const bot of botsInLockedRoom) {
                                try {
                                    const sessionRef = db.collection('gameSessions').doc(roomId);
                                    await db.runTransaction(async (t) => {
                                        const freshDoc = await t.get(sessionRef);
                                        if (!freshDoc.exists) return;
                                        const freshData = freshDoc.data();
                                        const playersMap = freshData.players || {};
                                        const currentSeatKey = Object.keys(playersMap).find(k => playersMap[k]?.id === bot.id);
                                        
                                        if (currentSeatKey !== undefined) {
                                            t.update(sessionRef, {
                                                [`players.${currentSeatKey}`]: admin.firestore.FieldValue.delete(),
                                                playerUserIds: admin.firestore.FieldValue.arrayRemove(bot.id),
                                                seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(bot.id),
                                                readyPlayers: admin.firestore.FieldValue.arrayRemove(bot.id),
                                                emptySeats: admin.firestore.FieldValue.increment(1)
                                            });
                                            io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: parseInt(currentSeatKey), userId: bot.id });
                                        }
                                    });
                                    activeBots.delete(bot.id);
                                    availableBots.add(bot.id);
                                } catch (e) {
                                    console.error("Error exiting locked room bot:", e);
                                }
                                await new Promise(r => setTimeout(r, 1500));
                            }
                            evacuatingRooms.delete(roomId);
                        })();
                    }
                }
                return;
            }

            // 2. Check if there is any real player in the room before acting
            const allSeated = Object.keys(currentPlayersMap).map(k => currentPlayersMap[k]?.id).filter(Boolean);
            const hasRealPlayers = (allSeated.length > 0 ? allSeated : seatedIds).some(id => !botProfiles.has(id));
            if (!hasRealPlayers) return;

            // 3. Evaluate room state (manages 5/6 ready, stall loop, or max wait timer)
            evaluateRoomState(roomId, io, db, admin, processToggleReady);
        });
    });
}

async function initBots(db, io, admin, processToggleReady) {
    try {
        const snapshot = await db.collection('userProfiles').where('isBot', '==', true).get();
        snapshot.forEach(doc => {
            botProfiles.set(doc.id, { id: doc.id, ...doc.data() });
            availableBots.add(doc.id);
        });

        console.log(`🤖 Successfully loaded ${availableBots.size} bots from DB.`);

        // Real-time listener: whenever you mark offline profiles as isBot: true, auto-add them immediately
        db.collection('userProfiles').where('isBot', '==', true).onSnapshot(snap => {
            snap.docChanges().forEach(change => {
                if (change.type === 'added' || change.type === 'modified') {
                    const doc = change.doc;
                    if (!botProfiles.has(doc.id)) {
                        botProfiles.set(doc.id, { id: doc.id, ...doc.data() });
                        availableBots.add(doc.id);
                        console.log(`🤖 New bot profile dynamically added to pool from DB: ${doc.data().username || doc.id}`);
                    }
                }
            });
        }, err => console.error("Bot profiles sync error:", err));
        
        if (io && admin && processToggleReady) {
            monitorPendingRoomsForBots(io, db, admin, processToggleReady);
        }
    } catch (e) {
        console.error("❌ Error loading bots:", e);
    }
}

function scheduleBotJoin(roomId, io, db, admin, processToggleReady) {
    if (evacuatingRooms.has(roomId)) return;
    const state = roomStallStates.get(roomId);
    if (state?.isMaxWaitExpired) return;

    // Do NOT restart or cancel if already waiting to join or actively joining!
    if (roomTimeouts.has(roomId) || roomIntervals.has(roomId)) return;

    // Wait 2 to 3 seconds before first bot joins so real players have a moment to enter
    const delayMs = Math.floor(Math.random() * 1000) + 2000;

    const timeoutId = setTimeout(() => {
        roomTimeouts.delete(roomId);
        const curState = roomStallStates.get(roomId);
        if (curState?.isMaxWaitExpired) return;

        // Try first join immediately
        processBotJoin(roomId, io, db, admin, processToggleReady);

        // Then continue filling every 1.2s until full
        const intervalId = setInterval(() => processBotJoin(roomId, io, db, admin, processToggleReady), 1200);
        roomIntervals.set(roomId, intervalId);
    }, delayMs);

    roomTimeouts.set(roomId, timeoutId);
}

async function processBotJoin(roomId, io, db, admin, processToggleReady) {
    if (availableBots.size === 0 || evacuatingRooms.has(roomId)) return;
    const state = roomStallStates.get(roomId);
    if (state?.isMaxWaitExpired) return stopRoomTimers(roomId);

    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        const doc = await sessionRef.get();
        if (!doc.exists) return stopRoomTimers(roomId);
        const d = doc.data();

        if (d.status !== 'pending' || d.password) {
            return stopRoomTimers(roomId);
        }

        const maxPlayers = d.maxPlayers || 6;
        const currentPlayersMap = d.players || {};
        const seatedIds = Object.keys(currentPlayersMap).map(k => currentPlayersMap[k]?.id).filter(Boolean);
        if (seatedIds.length >= maxPlayers) {
            return stopRoomTimers(roomId);
        }

        const hasRealPlayers = seatedIds.some(id => !botProfiles.has(id));
        if (!hasRealPlayers) {
            return stopRoomTimers(roomId);
        }

        const res = await seatBotInRoom(roomId, undefined, undefined, io, db, admin);
        if (!res) return stopRoomTimers(roomId);

        // Evaluate whether to ready up or enter stall loop
        evaluateRoomState(roomId, io, db, admin, processToggleReady);
    } catch (e) {
        console.error("Bot Join Error:", e);
    }
}

function simulateBotChatAndEmote(roomId, botId, io, db, admin) {
    setTimeout(async () => {
        if (activeBots.get(botId) !== roomId || evacuatingRooms.has(roomId)) return; 

        const doChat = Math.random() > 0.3; 

        if (doChat) {
            const text = chatMessages[Math.floor(Math.random() * chatMessages.length)];
            const msgData = {
                id: Date.now().toString() + botId,
                roomId,
                senderUserId: botId,
                messageText: text,
                sentAt: Date.now()
            };
            
            io.to(roomId).emit("receive_message", msgData);
        } else {
            const emote = emotes[Math.floor(Math.random() * emotes.length)];
            io.to(roomId).emit("receive_emoji", { roomId, playerId: botId, emoji: emote });
        }
    }, Math.floor(Math.random() * 4000) + 4000);
}

function handleBotKickOrExit(botId, roomId, io, db, admin, processToggleReady) {
    if (activeBots.has(botId)) {
        activeBots.delete(botId);
        availableBots.add(botId);
        scheduleBotJoin(roomId, io, db, admin, processToggleReady);
    }
}

async function releaseBotsFromRoom(roomId, io, db, admin) {
    if (evacuatingRooms.has(roomId)) return;

    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        const doc = await sessionRef.get();
        if (!doc.exists) return;
        
        const d = doc.data();
        const currentPlayers = d.players || {};
        let botsToRelease = [];
        let botIds = []; 

        Object.keys(currentPlayers).forEach(seat => {
            const pid = currentPlayers[seat]?.id;
            if (pid && botProfiles.has(pid)) {
                botsToRelease.push({ id: pid, seat: parseInt(seat) });
                botIds.push(pid);
            }
        });

        if (botsToRelease.length === 0) return;

        const updates = { 
            emptySeats: admin.firestore.FieldValue.increment(botsToRelease.length),
            playerUserIds: admin.firestore.FieldValue.arrayRemove(...botIds),
            seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(...botIds),
            readyPlayers: admin.firestore.FieldValue.arrayRemove(...botIds)
        };

        const isPlayingOrCooling = d.status === 'playing' || d.status === 'cooling_down';

        botsToRelease.forEach(bot => {
            if (isPlayingOrCooling) {
                updates[`players.${bot.seat}.quit`] = true;
            } else {
                updates[`players.${bot.seat}`] = admin.firestore.FieldValue.delete();
                io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: bot.seat, userId: bot.id });
            }
            
            activeBots.delete(bot.id);
            availableBots.add(bot.id);
        });

        await sessionRef.update(updates);
    } catch (e) {
        console.error("Error releasing bots:", e);
    }
}

async function checkAndEvacuateBots(roomId, io, db, admin) {
    if (evacuatingRooms.has(roomId)) return;

    try {
        const sessionRef = db.collection('gameSessions').doc(roomId);
        const doc = await sessionRef.get();
        if (!doc.exists) return;

        const d = doc.data();
        const seatedIds = d.seatedPlayerUserIds || [];
        
        const hasRealPlayers = seatedIds.some(id => !botProfiles.has(id));
        if (hasRealPlayers) return; 

        const botIdsInRoom = seatedIds.filter(id => botProfiles.has(id));
        if (botIdsInRoom.length === 0) return; 

        evacuatingRooms.add(roomId);
        stopRoomTimers(roomId);
        cleanUpRoomStallState(roomId);

        if (d.status === 'playing') {
            const gameRef = sessionRef.collection('games').doc(String(d.currentGameNumber));
            try {
                await gameRef.update({ status: 'cooling_down' });
                io.to(roomId).emit("receive_message", {
                    id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                    roomId,
                    senderUserId: 'system',
                    messageText: '🔔 All real players left. Game ended with no result.',
                    sentAt: Date.now(),
                    isSystem: true
                });
            } catch(e) {}
        }

        for (const botId of botIdsInRoom) {
            const checkDoc = await sessionRef.get();
            if (checkDoc.exists && checkDoc.data().seatedPlayerUserIds.some(id => !botProfiles.has(id))) {
                break; 
            }

            await db.runTransaction(async (t) => {
                const freshDoc = await t.get(sessionRef);
                if (!freshDoc.exists) return;
                const freshData = freshDoc.data();
                
                const playersMap = freshData.players || {};
                const seatIndex = Object.keys(playersMap).find(k => playersMap[k]?.id === botId);
                
                if (seatIndex !== undefined) {
                    t.update(sessionRef, {
                        [`players.${seatIndex}`]: admin.firestore.FieldValue.delete(),
                        playerUserIds: admin.firestore.FieldValue.arrayRemove(botId),
                        seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(botId),
                        readyPlayers: admin.firestore.FieldValue.arrayRemove(botId),
                        emptySeats: admin.firestore.FieldValue.increment(1)
                    });
                    io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: parseInt(seatIndex), userId: botId });
                }
            });

            activeBots.delete(botId);
            availableBots.add(botId);

            await new Promise(r => setTimeout(r, 1500));
        }

        evacuatingRooms.delete(roomId);

    } catch (e) {
        console.error("Evacuation Error:", e);
        evacuatingRooms.delete(roomId);
    }
}

async function handleBotLiftUp(botId, roomId, io, db, admin, processToggleReady) {
    if (botProfiles.has(botId) || activeBots.has(botId)) {
        activeBots.delete(botId);
        availableBots.add(botId);
        try {
            await db.collection("gameSessions").doc(roomId).update({
                playerUserIds: admin.firestore.FieldValue.arrayRemove(botId)
            });
        } catch(e) {}
        scheduleBotJoin(roomId, io, db, admin, processToggleReady);
        return true;
    }
    return false;
}

module.exports = { 
    initBots, 
    scheduleBotJoin, 
    handleBotKickOrExit, 
    releaseBotsFromRoom, 
    checkAndEvacuateBots, 
    handleBotLiftUp,
    evaluateRoomState,
    handleUnreadyPlayerLifted,
    handleBotEvicted,
    isBot,
    stopRoomTimers,
    cleanUpRoomStallState
};