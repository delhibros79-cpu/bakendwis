const admin = require("firebase-admin");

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
}

// --- SOCKET HANDLERS FOR JAKARO LOBBY & BOARD ---
function registerJakaroHandlers(io, socket, db, admin) {
    
    // Join room channel
    socket.on('jakaro_join_room', (data) => {
        const { roomId } = data || {};
        if (roomId) {
            socket.join(String(roomId));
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

    // ⚡ 0ms INSTANT SOCKET LEAVE ROOM
    socket.on('jakaro_leave', async (data, callback) => {
        const { roomId, userId } = data || {};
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
    });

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
}

module.exports = {
    setupJakaroRoutes,
    registerJakaroHandlers,
    stopJakaroRoomTimers
};
