const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_VOICE_HEARTBEAT_DELTA_SEC = 90;
const VOICE_FLUSH_THRESHOLD_SEC = 60;

const DAILY_GAME_TASKS = [
    {
        id: 'who_is_spy_1',
        progressKey: 'whoIsSpyGames',
        target: 1,
        reward: 100,
        title: 'Play 1 Who Is Spy Game',
        description: 'Complete 1 Who Is Spy match today.',
    },
    {
        id: 'who_is_spy_10',
        progressKey: 'whoIsSpyGames',
        target: 10,
        reward: 500,
        title: 'Play 10 Who Is Spy Games',
        description: 'Complete 10 Who Is Spy matches today.',
    },
    {
        id: 'ludo_1',
        progressKey: 'ludoGames',
        target: 1,
        reward: 100,
        title: 'Play 1 Completed Ludo Game',
        description: 'Finish 1 full Ludo match until completion.',
    },
    {
        id: 'jakaro_1',
        progressKey: 'jakaroGames',
        target: 1,
        reward: 100,
        title: 'Play 1 Completed Jakaro Game',
        description: 'Finish 1 full Jakaro match until completion.',
    },
    {
        id: 'voice_room_1h',
        progressKey: 'voiceRoomSeconds',
        target: 3600,
        reward: 1000,
        title: 'Stay in Voice Room for 1 Hour',
        description: 'Spend 60 minutes in Voice Rooms today.',
    },
    {
        id: 'gacha_1',
        progressKey: 'gachaSpins',
        target: 1,
        reward: 100,
        title: 'Spin a Gacha',
        description: 'Spin the Family Gacha once today.',
    },
    {
        id: 'fruit_greedy_1',
        progressKey: 'fruitGreedyGames',
        target: 1,
        reward: 100,
        title: 'Play Fruit Greedy Game',
        description: 'Place a bet in Fruit Greedy today.',
    },
    {
        id: 'super_slot_1',
        progressKey: 'superSlotGames',
        target: 1,
        reward: 100,
        title: 'Play 1 Super Slot Game',
        description: 'Spin the Super Slot machine today.',
    },
    {
        id: 'greedy_1',
        progressKey: 'greedyGames',
        target: 1,
        reward: 100,
        title: 'Play Greedy Game',
        description: 'Place a bet in Greedy Game today.',
    },
    {
        id: 'tic_tac_toe_1',
        progressKey: 'ticTacToeGames',
        target: 1,
        reward: 100,
        title: 'Play Tic Tac Toe',
        description: 'Finish 1 Tic Tac Toe match (win or draw).',
    },
];

const DAILY_GAME_TASKS_BY_ID = Object.fromEntries(
    DAILY_GAME_TASKS.map((task) => [task.id, task])
);

const PROGRESS_MAX_TARGETS = DAILY_GAME_TASKS.reduce((acc, task) => {
    acc[task.progressKey] = Math.max(acc[task.progressKey] || 0, task.target);
    return acc;
}, {});

// Map<dateStr, Set<string>> holding `${userId}:${progressKey}` keys that already hit daily cap.
const completedTodayCache = new Map();
// Map<userId, { socketId, roomId, date, lastTickAt, pendingSeconds, flushing }>
const voiceStayTracker = new Map();

function getIstDateString(dateOrMs = Date.now()) {
    const ms = dateOrMs instanceof Date ? dateOrMs.getTime() : Number(dateOrMs);
    const safeMs = Number.isFinite(ms) ? ms : Date.now();
    return new Date(safeMs + IST_OFFSET_MS).toISOString().split('T')[0];
}

function getSecondsSinceIstMidnight(ms = Date.now()) {
    const istDate = new Date(ms + IST_OFFSET_MS);
    return (
        istDate.getUTCHours() * 3600 +
        istDate.getUTCMinutes() * 60 +
        istDate.getUTCSeconds()
    );
}

function isBotUserId(userId) {
    return !userId || typeof userId !== 'string' || userId.startsWith('bot_');
}

function getCacheKey(userId, progressKey) {
    return `${userId}:${progressKey}`;
}

function isCompletedInCache(dateStr, userId, progressKey) {
    const set = completedTodayCache.get(dateStr);
    return !!(set && set.has(getCacheKey(userId, progressKey)));
}

function markCompletedInCache(dateStr, userId, progressKey) {
    let set = completedTodayCache.get(dateStr);
    if (!set) {
        if (completedTodayCache.size >= 2) {
            const oldestKey = completedTodayCache.keys().next().value;
            if (oldestKey) completedTodayCache.delete(oldestKey);
        }
        set = new Set();
        completedTodayCache.set(dateStr, set);
    }
    set.add(getCacheKey(userId, progressKey));
}

function clearDailyTaskMemoryState() {
    completedTodayCache.clear();
    voiceStayTracker.clear();
}

async function recordDailyTaskProgress(db, adminSdk, userId, progressKey, delta = 1, options = {}) {
    if (!db || isBotUserId(userId)) return null;
    if (!PROGRESS_MAX_TARGETS[progressKey]) return null;

    const cleanDelta = Math.floor(Number(delta) || 0);
    if (cleanDelta <= 0) return null;

    const todayStr = options.todayStr || getIstDateString(options.nowMs || Date.now());
    const cap = options.maxCap !== undefined ? options.maxCap : PROGRESS_MAX_TARGETS[progressKey];

    if (cap && isCompletedInCache(todayStr, userId, progressKey)) {
        return { skipped: true, date: todayStr, progressKey, value: cap };
    }

    const userRef = db.collection('userProfiles').doc(userId);
    const result = await db.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        if (!snap.exists) return null;

        const data = snap.data() || {};
        if (data.isBot === true) return null;

        const existing = data.dailyGameTasks || {};
        if (existing.date && existing.date > todayStr) {
            return { skipped: true, date: existing.date, progressKey, value: 0 };
        }
        const isSameDay = existing.date === todayStr;

        const progress = isSameDay && existing.progress && typeof existing.progress === 'object'
            ? { ...existing.progress }
            : {};
        const claimed = isSameDay && Array.isArray(existing.claimed)
            ? [...existing.claimed]
            : [];

        const prevVal = Math.max(0, Math.floor(Number(progress[progressKey]) || 0));
        if (cap && prevVal >= cap) {
            markCompletedInCache(todayStr, userId, progressKey);
            if (isSameDay) {
                return { skipped: true, date: todayStr, progressKey, value: prevVal };
            }
        }

        let nextVal = prevVal + cleanDelta;
        if (cap) {
            nextVal = Math.min(cap, nextVal);
        }

        if (isSameDay && nextVal === prevVal) {
            return { skipped: true, date: todayStr, progressKey, value: prevVal };
        }

        progress[progressKey] = nextVal;

        t.update(userRef, {
            dailyGameTasks: {
                date: todayStr,
                progress,
                claimed,
            },
        });

        if (cap && nextVal >= cap) {
            markCompletedInCache(todayStr, userId, progressKey);
        }

        return { skipped: false, date: todayStr, progressKey, value: nextVal };
    });

    return result;
}

async function recordDailyTaskProgressForUsers(db, adminSdk, userIds, progressKey, delta = 1, options = {}) {
    if (!Array.isArray(userIds) || userIds.length === 0) return [];
    const uniqueHumanIds = Array.from(new Set(userIds)).filter((id) => !isBotUserId(id));
    if (uniqueHumanIds.length === 0) return [];

    return Promise.all(
        uniqueHumanIds.map((uid) =>
            recordDailyTaskProgress(db, adminSdk, uid, progressKey, delta, options).catch((err) => {
                console.error(`[DailyTasks] Failed updating ${progressKey} for ${uid}:`, err.message);
                return null;
            })
        )
    );
}

async function flushVoiceSeconds(db, adminSdk, userId, seconds, todayStr) {
    const cleanSeconds = Math.floor(Number(seconds) || 0);
    if (cleanSeconds <= 0) return null;
    return recordDailyTaskProgress(db, adminSdk, userId, 'voiceRoomSeconds', cleanSeconds, {
        todayStr,
        maxCap: PROGRESS_MAX_TARGETS.voiceRoomSeconds,
    });
}

function onVoiceUserEnter(db, adminSdk, userId, socketId, roomId, options = {}) {
    if (isBotUserId(userId)) return;
    const now = options.nowMs || Date.now();
    const todayStr = getIstDateString(now);

    const existing = voiceStayTracker.get(userId);
    if (existing) {
        const rawDeltaSec = Math.max(0, Math.floor((now - existing.lastTickAt) / 1000));
        const creditedSec = existing.socketId === socketId
            ? Math.min(MAX_VOICE_HEARTBEAT_DELTA_SEC, rawDeltaSec)
            : 0;

        if (existing.date !== todayStr) {
            const yesterdayDate = existing.date;
            const prevPending = existing.pendingSeconds;
            existing.date = todayStr;
            existing.pendingSeconds = 0;
            if (prevPending > 0 && db) {
                flushVoiceSeconds(db, adminSdk, userId, prevPending, yesterdayDate).catch(() => {});
            }
        }

        if (creditedSec > 0) {
            const cappedToday = existing.date === todayStr
                ? Math.min(creditedSec, getSecondsSinceIstMidnight(now))
                : creditedSec;
            existing.pendingSeconds += cappedToday;
        }
        existing.socketId = socketId || existing.socketId;
        existing.roomId = roomId || existing.roomId;
        existing.lastTickAt = now;
        return;
    }

    voiceStayTracker.set(userId, {
        socketId: socketId || null,
        roomId: roomId || null,
        date: todayStr,
        lastTickAt: now,
        pendingSeconds: 0,
        flushing: false,
    });
}

async function onVoiceUserHeartbeat(db, adminSdk, userId, socketId, roomId, options = {}) {
    if (isBotUserId(userId)) return null;
    const now = options.nowMs || Date.now();
    const todayStr = getIstDateString(now);

    let entry = voiceStayTracker.get(userId);
    if (!entry) {
        entry = {
            socketId: socketId || null,
            roomId: roomId || null,
            date: todayStr,
            lastTickAt: now,
            pendingSeconds: 0,
            flushing: false,
        };
        voiceStayTracker.set(userId, entry);
        return null;
    }

    // Prevent older stale socket tabs from double-counting the same user
    if (socketId && entry.socketId && entry.socketId !== socketId) {
        return null;
    }

    if (isCompletedInCache(todayStr, userId, 'voiceRoomSeconds')) {
        entry.lastTickAt = now;
        entry.date = todayStr;
        entry.pendingSeconds = 0;
        return { skipped: true, value: PROGRESS_MAX_TARGETS.voiceRoomSeconds };
    }

    const rawDeltaSec = Math.floor((now - entry.lastTickAt) / 1000);
    if (rawDeltaSec <= 0) return null;

    let creditedSec = Math.min(MAX_VOICE_HEARTBEAT_DELTA_SEC, rawDeltaSec);
    entry.lastTickAt = rawDeltaSec > MAX_VOICE_HEARTBEAT_DELTA_SEC
        ? now
        : entry.lastTickAt + creditedSec * 1000;

    if (entry.date !== todayStr) {
        const yesterdayDate = entry.date;
        const secAfterMidnight = Math.min(creditedSec, getSecondsSinceIstMidnight(now));
        const yesterdaySlice = Math.max(0, creditedSec - secAfterMidnight);
        const yesterdayTotal = entry.pendingSeconds + yesterdaySlice;

        entry.date = todayStr;
        entry.pendingSeconds = 0;
        creditedSec = secAfterMidnight;

        if (yesterdayTotal > 0 && db) {
            flushVoiceSeconds(db, adminSdk, userId, yesterdayTotal, yesterdayDate).catch(() => {});
        }
    }

    entry.pendingSeconds += creditedSec;

    if (entry.pendingSeconds >= VOICE_FLUSH_THRESHOLD_SEC && !entry.flushing && db) {
        const toFlush = entry.pendingSeconds;
        entry.pendingSeconds = 0;
        entry.flushing = true;
        try {
            return await flushVoiceSeconds(db, adminSdk, userId, toFlush, todayStr);
        } catch (err) {
            if (entry.date === todayStr) {
                entry.pendingSeconds = Math.min(
                    PROGRESS_MAX_TARGETS.voiceRoomSeconds,
                    entry.pendingSeconds + toFlush
                );
            }
            console.error(`[DailyTasks] Voice heartbeat flush error for ${userId}:`, err.message);
            return null;
        } finally {
            entry.flushing = false;
        }
    }

    return null;
}

async function onVoiceUserExit(db, adminSdk, userId, socketId, options = {}) {
    if (isBotUserId(userId)) return null;
    const entry = voiceStayTracker.get(userId);
    if (!entry) return null;

    // If user switched to a newer active socket, don't clear tracking when old socket closes
    if (socketId && entry.socketId && entry.socketId !== socketId) {
        return null;
    }

    voiceStayTracker.delete(userId);

    const now = options.nowMs || Date.now();
    const todayStr = getIstDateString(now);

    if (isCompletedInCache(todayStr, userId, 'voiceRoomSeconds') && entry.date === todayStr) {
        return { skipped: true, value: PROGRESS_MAX_TARGETS.voiceRoomSeconds };
    }

    const rawDeltaSec = Math.max(0, Math.floor((now - entry.lastTickAt) / 1000));
    const creditedSec = Math.min(MAX_VOICE_HEARTBEAT_DELTA_SEC, rawDeltaSec);

    if (entry.date !== todayStr) {
        const yesterdayDate = entry.date;
        const secAfterMidnight = Math.min(creditedSec, getSecondsSinceIstMidnight(now));
        const yesterdaySlice = Math.max(0, creditedSec - secAfterMidnight);
        const yesterdayTotal = entry.pendingSeconds + yesterdaySlice;

        if (yesterdayTotal > 0 && db) {
            await flushVoiceSeconds(db, adminSdk, userId, yesterdayTotal, yesterdayDate).catch(() => {});
        }
        if (secAfterMidnight > 0 && db) {
            return await flushVoiceSeconds(db, adminSdk, userId, secAfterMidnight, todayStr);
        }
        return null;
    }

    const totalToFlush = entry.pendingSeconds + creditedSec;
    if (totalToFlush <= 0 || !db) return null;

    return await flushVoiceSeconds(db, adminSdk, userId, totalToFlush, todayStr);
}

async function claimDailyGameTask(db, adminSdk, uid, taskId, options = {}) {
    const task = DAILY_GAME_TASKS_BY_ID[taskId];
    if (!task) {
        const err = new Error('Invalid daily task requested');
        err.statusCode = 400;
        throw err;
    }

    const todayStr = options.todayStr || getIstDateString(options.nowMs || Date.now());
    const userRef = db.collection('userProfiles').doc(uid);

    return await db.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        if (!snap.exists) {
            const err = new Error('User profile not found');
            err.statusCode = 404;
            throw err;
        }

        const data = snap.data() || {};
        const dailyGameTasks = data.dailyGameTasks || {};

        if (dailyGameTasks.date !== todayStr) {
            const err = new Error('Task requirement not met yet today');
            err.statusCode = 400;
            throw err;
        }

        const progress = dailyGameTasks.progress && typeof dailyGameTasks.progress === 'object'
            ? { ...dailyGameTasks.progress }
            : {};
        const claimed = Array.isArray(dailyGameTasks.claimed)
            ? [...dailyGameTasks.claimed]
            : [];

        if (claimed.includes(task.id)) {
            const err = new Error('Already claimed today');
            err.statusCode = 429;
            throw err;
        }

        const currentProgress = Math.max(0, Math.floor(Number(progress[task.progressKey]) || 0));
        if (currentProgress < task.target) {
            const err = new Error('Task requirement not met yet');
            err.statusCode = 400;
            throw err;
        }

        const newClaimed = [...claimed, task.id];
        const currentCoins = Number(data.coins) || 0;
        const newCoins = currentCoins + task.reward;

        t.update(userRef, {
            dailyGameTasks: {
                date: todayStr,
                progress,
                claimed: newClaimed,
            },
            coins: adminSdk.firestore.FieldValue.increment(task.reward),
        });

        return {
            success: true,
            taskId: task.id,
            rewardGranted: task.reward,
            newCoins,
            claimedDate: todayStr,
            claimed: newClaimed,
        };
    });
}

module.exports = {
    IST_OFFSET_MS,
    MAX_VOICE_HEARTBEAT_DELTA_SEC,
    VOICE_FLUSH_THRESHOLD_SEC,
    DAILY_GAME_TASKS,
    DAILY_GAME_TASKS_BY_ID,
    PROGRESS_MAX_TARGETS,
    getIstDateString,
    getSecondsSinceIstMidnight,
    recordDailyTaskProgress,
    recordDailyTaskProgressForUsers,
    onVoiceUserEnter,
    onVoiceUserHeartbeat,
    onVoiceUserExit,
    claimDailyGameTask,
    clearDailyTaskMemoryState,
    _voiceStayTracker: voiceStayTracker,
};

