const admin = require("firebase-admin");
const { recordDailyTaskProgressForUsers } = require("./dailyTaskHelper");

// --- IN-MEMORY BOT POOL FOR JAKARO ---
const jakaroBotProfiles = new Map();
const jakaroAvailableBots = new Set();
const jakaroRoomBotTimers = new Map(); // roomId => { initialTimer: Timeout, intervalTimer: Timeout }

// --- INITIALIZE BOT PROFILES FROM FIRESTORE ---
function initJakaroBots(db) {
    try {
        db.collection('userProfiles').where('isBot', '==', true).get().then(snapshot => {
            snapshot.forEach(doc => {
                const data = doc.data();
                jakaroBotProfiles.set(doc.id, { id: doc.id, ...data });
                jakaroAvailableBots.add(doc.id);
            });
            console.log(`🎲 [Jakaro Bots] Loaded ${jakaroAvailableBots.size} bot profiles for Jakaro.`);
        }).catch(err => console.error("Error loading Jakaro bots:", err));

        db.collection('userProfiles').where('isBot', '==', true).onSnapshot(snap => {
            snap.docChanges().forEach(change => {
                if (change.type === 'added' || change.type === 'modified') {
                    const doc = change.doc;
                    jakaroBotProfiles.set(doc.id, { id: doc.id, ...doc.data() });
                    jakaroAvailableBots.add(doc.id);
                }
            });
        }, err => console.error("Jakaro bot sync error:", err));
    } catch (e) {
        console.error("Failed to init Jakaro bots:", e);
    }
}

// --- STOP BOT TIMERS FOR A ROOM ---
function stopJakaroRoomTimers(roomId) {
    const key = String(roomId);
    const timers = jakaroRoomBotTimers.get(key);
    if (timers) {
        if (timers.initialTimer) clearTimeout(timers.initialTimer);
        if (timers.intervalTimer) clearTimeout(timers.intervalTimer);
        jakaroRoomBotTimers.delete(key);
    }
}

// --- ATOMICALLY SEAT ONE BOT IN A JAKARO ROOM ---
async function seatOneBotInJakaroRoom(roomId, db, io) {
    if (jakaroBotProfiles.size === 0) return false;
    
    try {
        const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
        let seatedBotInfo = null;
        let seatedIndex = null;

        await db.runTransaction(async (t) => {
            const docSnap = await t.get(jakaroRef);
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
            const candidates = Array.from(jakaroBotProfiles.values()).filter(b => !currentSeated.includes(b.id));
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

            t.update(jakaroRef, {
                players: players,
                seatedPlayerUserIds: newSeated,
                playerUserIds: admin.firestore.FieldValue.arrayUnion(chosenBot.id)
            });

            seatedBotInfo = botPlayerInfo;
            seatedIndex = emptySeat;
        });

        if (seatedBotInfo && seatedIndex !== null && io) {
            console.log(`🤖 [Jakaro Bot] Bot "${seatedBotInfo.username}" sat in seat ${seatedIndex} in room ${roomId}.`);
            io.to(String(roomId)).emit("jakaro_room_update", {
                type: 'TAKE_SEAT',
                seatIndex: seatedIndex,
                player: seatedBotInfo,
                userId: seatedBotInfo.id
            });
            return true;
        }
    } catch (e) {
        console.error(`[Jakaro Bot] Error seating bot in room ${roomId}:`, e);
    }
    return false;
}

// --- SCHEDULE BOTS FOR PENDING ROOM (Initial delay, then every 2-3s) ---
function scheduleJakaroBots(roomId, db, io, initialDelay = 5000) {
    const key = String(roomId);
    if (jakaroRoomBotTimers.has(key)) return;

    const timerState = { initialTimer: null, intervalTimer: null };
    jakaroRoomBotTimers.set(key, timerState);

    console.log(`⏳ [Jakaro Bot] Scheduled bot entry for room ${roomId}: Waiting ${initialDelay / 1000}s...`);

    timerState.initialTimer = setTimeout(async () => {
        timerState.initialTimer = null;

        const sessionDoc = await db.collection('jakaroSessions').doc(key).get();
        if (!sessionDoc.exists) return stopJakaroRoomTimers(roomId);
        const data = sessionDoc.data();

        if (data.status !== 'pending' || data.password) {
            return stopJakaroRoomTimers(roomId);
        }

        const maxPlayers = data.maxPlayers || 4;
        const seated = data.seatedPlayerUserIds || [];
        if (seated.length >= maxPlayers) {
            return stopJakaroRoomTimers(roomId);
        }

        // Seat first bot
        await seatOneBotInJakaroRoom(roomId, db, io);

        // Schedule remaining bots every 2-3 seconds
        const scheduleNext = () => {
            const nextDelay = Math.floor(Math.random() * 1000) + 2000;
            timerState.intervalTimer = setTimeout(async () => {
                timerState.intervalTimer = null;

                const checkDoc = await db.collection('jakaroSessions').doc(key).get();
                if (!checkDoc.exists) return stopJakaroRoomTimers(roomId);
                const curData = checkDoc.data();

                if (curData.status !== 'pending' || curData.password) {
                    return stopJakaroRoomTimers(roomId);
                }

                const curMaxPlayers = curData.maxPlayers || 4;
                const curSeated = curData.seatedPlayerUserIds || [];
                if (curSeated.length >= curMaxPlayers) {
                    console.log(`✅ [Jakaro Bot] Room ${roomId} full (${curSeated.length}/${curMaxPlayers}). Stopping bot join.`);
                    return stopJakaroRoomTimers(roomId);
                }

                await seatOneBotInJakaroRoom(roomId, db, io);

                const recheckDoc = await db.collection('jakaroSessions').doc(key).get();
                if (recheckDoc.exists && recheckDoc.data().status === 'pending' && (recheckDoc.data().seatedPlayerUserIds || []).length < curMaxPlayers) {
                    scheduleNext();
                } else {
                    stopJakaroRoomTimers(roomId);
                }
            }, nextDelay);
        };

        scheduleNext();
    }, initialDelay);
}

// --- MONITOR PENDING JAKARO ROOMS ---
function monitorPendingJakaroRooms(db, io) {
    db.collection('jakaroSessions').where('status', '==', 'pending').onSnapshot((snapshot) => {
        snapshot.forEach((doc) => {
            const d = doc.data();
            const roomId = doc.id;

            if (d.password) {
                stopJakaroRoomTimers(roomId);
                return;
            }

            const maxPlayers = d.maxPlayers || 4;
            const seatedIds = d.seatedPlayerUserIds || [];
            if (seatedIds.length >= maxPlayers) {
                stopJakaroRoomTimers(roomId);
                return;
            }

            // Only enter bots if there is at least one real human player
            const hasRealPlayer = seatedIds.some(id => !jakaroBotProfiles.has(id));
            if (!hasRealPlayer) {
                stopJakaroRoomTimers(roomId);
                return;
            }

            if (!jakaroRoomBotTimers.has(String(roomId))) {
                scheduleJakaroBots(roomId, db, io, 5000);
            }
        });
    }, err => console.error("Jakaro pending rooms monitor error:", err));
}

// --- SETUP JAKARO ROUTES AND MONITORS ---
function setupJakaroRoutes(app, db, io, admin) {
    initJakaroBots(db);
    if (io) {
        monitorPendingJakaroRooms(db, io);
    }

    if (app) {
        app.post('/api/jakaro/leave', async (req, res) => {
            const { roomId, userId, forceExit } = req.body || {};
            if (!roomId) return res.status(400).json({ error: 'Missing roomId' });
            try {
                const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
                const docSnap = await jakaroRef.get();
                if (!docSnap.exists) {
                    return res.json({ success: true, roomDeleted: true });
                }
                const d = docSnap.data();
                if (d.status === 'completed') {
                    stopJakaroRoomTimers(roomId);
                    await jakaroRef.delete();
                    if (io) io.to(String(roomId)).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
                    return res.json({ success: true, roomDeleted: true });
                }
                // Keep active match alive so players can rejoin (matching Ludo)
                if (d.status === 'playing' && !forceExit) {
                    return res.json({ success: true, roomDeleted: false });
                }
                const currentPlayers = { ...(d.players || {}) };
                if (userId) {
                    Object.keys(currentPlayers).forEach(k => {
                        if (currentPlayers[k]?.id === userId) delete currentPlayers[k];
                    });
                }
                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== userId);
                const remainingRealPlayers = newSeated.filter(id => !jakaroBotProfiles.has(id));
                if (remainingRealPlayers.length === 0) {
                    stopJakaroRoomTimers(roomId);
                    await jakaroRef.delete();
                    if (io) io.to(String(roomId)).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
                    return res.json({ success: true, roomDeleted: true });
                }
                await jakaroRef.update({
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: (d.playerUserIds || []).filter(id => id !== userId)
                });
                return res.json({ success: true, roomDeleted: false });
            } catch (e) {
                console.error("Jakaro HTTP leave error:", e);
                return res.status(500).json({ error: e.message });
            }
        });
    }
}

// --- SOCKET HANDLERS FOR JAKARO LOBBY & BOARD ---
function registerJakaroHandlers(io, socket, db, admin) {
    
    // Join room channel
    socket.on('jakaro_join_room', (data) => {
        const { roomId, userId } = data || {};
        if (roomId) {
            socket.join(String(roomId));
        }
        if (userId && !socket.userId && (!socket.user || socket.user.uid === userId)) {
            socket.userId = userId;
        }
    });

    // ⚡ 0ms INSTANT SOCKET SEAT TAKING / SWITCHING
    socket.on('jakaro_take_seat', async (data, callback) => {
        const { roomId, seatIndex, userId, player } = data || {};
        if (!roomId || seatIndex === undefined || !userId) {
            if (callback) callback({ success: false, error: 'Missing parameters' });
            return;
        }

        try {
            const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
            let targetSeat = parseInt(seatIndex);

            // 1. Instantly broadcast to all clients in the room for 0ms visual feedback
            io.to(String(roomId)).emit('jakaro_room_update', {
                type: 'TAKE_SEAT',
                seatIndex: targetSeat,
                player: player || { id: userId, username: 'Player', photoURL: null },
                userId
            });

            if (callback) callback({ success: true, seatIndex: targetSeat });

            // 2. Persist to Firestore in the background
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(jakaroRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                const currentPlayers = { ...(d.players || {}) };
                const lockedSeats = d.lockedSeats || [];
                if (lockedSeats.includes(targetSeat)) return;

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

                t.update(jakaroRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: admin.firestore.FieldValue.arrayUnion(userId)
                });
            });
        } catch (err) {
            console.error('[Jakaro Socket] Take seat error:', err);
            if (callback) callback({ success: false, error: err.message });
        }
    });

    // ⚡ 0ms INSTANT SOCKET SPECTATING
    socket.on('jakaro_spectate', async (data, callback) => {
        const { roomId, userId } = data || {};
        if (!roomId || !userId) {
            if (callback) callback({ success: false });
            return;
        }

        try {
            io.to(String(roomId)).emit('jakaro_room_update', {
                type: 'SPECTATE',
                userId
            });

            if (callback) callback({ success: true });

            const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(jakaroRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                const currentPlayers = { ...(d.players || {}) };
                Object.keys(currentPlayers).forEach(k => {
                    if (currentPlayers[k]?.id === userId) {
                        delete currentPlayers[k];
                    }
                });

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== userId);
                t.update(jakaroRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: admin.firestore.FieldValue.arrayUnion(userId)
                });

                if (d.status === 'pending' && !d.password) {
                    stopJakaroRoomTimers(roomId);
                    scheduleJakaroBots(roomId, db, io, 5000);
                }
            });
        } catch (err) {
            console.error('[Jakaro Socket] Spectate error:', err);
            if (callback) callback({ success: false });
        }
    });

    // Handle both jakaro_leave and jakaro_leave_room
    const handleLeaveRoom = async (data, callback) => {
        const { roomId, userId, forceExit } = data || {};
        if (!roomId || !userId) return;

        try {
            socket.leave(String(roomId));
            io.to(String(roomId)).emit('jakaro_room_update', {
                type: 'LEAVE',
                userId
            });

            if (callback) callback({ success: true });

            const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(jakaroRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();

                // If game already completed, delete the room completely!
                if (d.status === 'completed') {
                    stopJakaroRoomTimers(roomId);
                    t.delete(jakaroRef);
                    io.to(String(roomId)).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
                    return;
                }

                // If match is active ('playing') and not an explicit force exit, do not remove player or delete room
                if (d.status === 'playing' && !forceExit) {
                    return;
                }

                const currentPlayers = { ...(d.players || {}) };
                Object.keys(currentPlayers).forEach(k => {
                    if (currentPlayers[k]?.id === userId) {
                        delete currentPlayers[k];
                    }
                });

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== userId);
                const newPlayers = (d.playerUserIds || []).filter(id => id !== userId);

                // If no real human players left, clean up bots and room
                const remainingRealPlayers = newSeated.filter(id => !jakaroBotProfiles.has(id));
                if (remainingRealPlayers.length === 0) {
                    stopJakaroRoomTimers(roomId);
                    t.delete(jakaroRef);
                    io.to(String(roomId)).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
                    return;
                }

                t.update(jakaroRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated,
                    playerUserIds: newPlayers
                });
            });
        } catch (err) {
            console.error('[Jakaro Socket] Leave error:', err);
        }
    };

    // ⚡ 0ms INSTANT SOCKET LEAVE ROOM
    socket.on('jakaro_leave', handleLeaveRoom);
    socket.on('jakaro_leave_room', handleLeaveRoom);

    // ⚡ 0ms INSTANT SOCKET KICK PLAYER
    socket.on('jakaro_kick_player', async (data) => {
        const { roomId, seatIndex, targetUserId, hostUserId } = data || {};
        if (!roomId || seatIndex === undefined || !targetUserId) return;

        try {
            io.to(String(roomId)).emit('jakaro_room_update', {
                type: 'PLAYER_KICKED',
                seatIndex: parseInt(seatIndex),
                userId: targetUserId
            });

            const jakaroRef = db.collection('jakaroSessions').doc(String(roomId));
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(jakaroRef);
                if (!docSnap.exists) return;
                const d = docSnap.data();
                if (d.hostUserId !== hostUserId) return;

                const currentPlayers = { ...(d.players || {}) };
                delete currentPlayers[seatIndex];

                const newSeated = (d.seatedPlayerUserIds || []).filter(id => id !== targetUserId);
                t.update(jakaroRef, {
                    players: currentPlayers,
                    seatedPlayerUserIds: newSeated
                });
            });
        } catch (err) {
            console.error('[Jakaro Socket] Kick error:', err);
        }
    });

    // 🏆 GAME COMPLETED & AUTO-DELETE (as in Ludo game)
    socket.on('jakaro_game_completed', async (data) => {
        const { roomId, winner, winningTeam, rankings } = data || {};
        if (!roomId) return;

        const roomKey = String(roomId);
        const requesterId = (socket.user && socket.user.uid) || socket.userId || null;

        try {
            const jakaroRef = db.collection('jakaroSessions').doc(roomKey);
            let completionResult = null;

            await db.runTransaction(async (t) => {
                const docSnap = await t.get(jakaroRef);
                if (!docSnap.exists) return;
                const d = docSnap.data() || {};

                // Only complete matches that were actively playing and not already credited
                if (d.status !== 'playing' || d.dailyTaskCredited === true) return;

                const seatedIds = Array.isArray(d.seatedPlayerUserIds) ? d.seatedPlayerUserIds : [];
                const playerIds = Array.isArray(d.playerUserIds) ? d.playerUserIds : [];
                if (requesterId && !seatedIds.includes(requesterId) && !playerIds.includes(requesterId)) {
                    return;
                }

                const playersMap = d.players || {};
                const humanSeatedIds = Object.values(playersMap)
                    .filter(p => p && p.id && !p.isBot && !jakaroBotProfiles.has(p.id))
                    .map(p => p.id);

                t.update(jakaroRef, {
                    status: 'completed',
                    winner: winner || null,
                    winningTeam: winningTeam || null,
                    rankings: rankings || [],
                    dailyTaskCredited: true,
                    completedAt: admin.firestore.FieldValue.serverTimestamp()
                });

                completionResult = { humanSeatedIds };
            });

            if (!completionResult) return;

            console.log(`🏆 [Jakaro Server] Room ${roomId} Game Completed! Winner: ${winner || winningTeam}`);

            if (completionResult.humanSeatedIds.length > 0) {
                recordDailyTaskProgressForUsers(db, admin, completionResult.humanSeatedIds, 'jakaroGames', 1, { maxCap: 1 })
                    .catch(err => console.error('[DailyTasks] Jakaro task progress error:', err));
            }

            io.to(roomKey).emit('jakaro_room_update', {
                type: 'GAME_COMPLETED',
                roomId,
                winner,
                winningTeam,
                rankings
            });

            // Auto-delete room from server 30 seconds after game completion (as in ludo)
            setTimeout(async () => {
                try {
                    await jakaroRef.delete();
                    console.log(`🗑️ [Jakaro Server] Room ${roomId} automatically deleted after completion.`);
                    io.to(roomKey).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
                } catch (e) {
                    // ignore if already deleted
                }
            }, 30000);
        } catch (err) {
            console.error('[Jakaro Socket] Game completed error:', err);
        }
    });

    // 🤖 AUTO-MOVE / AFK MODE TOGGLE (matching Ludo game)
    socket.on('jakaro_set_auto', async (data) => {
        const { roomId, seat, isAuto } = data || {};
        if (!roomId || seat === undefined) return;
        io.to(String(roomId)).emit('jakaro_room_update', {
            type: 'AUTO_MODE_CHANGED',
            seat: parseInt(seat),
            isAuto: !!isAuto
        });
    });

    // 🗑️ IMMEDIATE DELETE ROOM ON EXIT
    socket.on('jakaro_delete_room', async (data) => {
        const { roomId } = data || {};
        if (!roomId) return;
        try {
            stopJakaroRoomTimers(roomId);
            await db.collection('jakaroSessions').doc(String(roomId)).delete();
            io.to(String(roomId)).emit('jakaro_room_update', { type: 'ROOM_DELETED', roomId });
            console.log(`🗑️ [Jakaro Server] Room ${roomId} manually deleted.`);
        } catch (err) {
            console.error('[Jakaro Socket] Delete room error:', err);
        }
    });
}

module.exports = {
    setupJakaroRoutes,
    registerJakaroHandlers,
    stopJakaroRoomTimers
};
