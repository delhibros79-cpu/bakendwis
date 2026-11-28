// friendsHandler.js — Server-side Friends, Requests, Search, Unfriend & Block APIs

const { rejectOrCancelProposalsForDm } = require('./cpProposalHelper');

const OFFICIAL_BOT_ID = 'official_bot';

async function verifyAuth(req, adminSdk) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return null;
    }
    try {
        const decoded = await adminSdk.auth().verifyIdToken(authHeader.split(' ')[1]);
        return decoded;
    } catch (e) {
        return null;
    }
}

function getDmId(uid1, uid2) {
    return [uid1, uid2].sort().join('_');
}

function isValidTargetUserId(targetUserId, currentUid) {
    if (typeof targetUserId !== 'string') return false;
    const trimmed = targetUserId.trim();
    if (!trimmed || trimmed.includes('/') || trimmed === currentUid) return false;
    return true;
}

function toPublicPlayerProfile(id, data) {
    if (!data) return null;
    return {
        id,
        username: data.username || 'Player',
        photoURL: data.photoURL || null,
        displayId: data.displayId || null,
        gender: data.gender || '',
        gamesPlayed: Number(data.gamesPlayed) || 0,
        wins: Number(data.wins) || 0,
        xp: Number(data.xp) || 0,
        aura: Number(data.aura) || 0,
        level: Number(data.level) || 1,
        signature: data.signature || '',
        isVip: Boolean(data.isVip),
        vipLevel: Number(data.vipLevel) || 0,
        activeFrameId: data.activeFrameId || null,
        familyId: data.familyId || null,
        familyName: data.familyName || null,
        isBot: Boolean(data.isBot),
    };
}

async function getProfilesMap(db, userIds) {
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    const result = new Map();
    if (uniqueIds.length === 0) return result;

    for (let i = 0; i < uniqueIds.length; i += 200) {
        const chunk = uniqueIds.slice(i, i + 200);
        const refs = chunk.map((id) => db.collection('userProfiles').doc(id));
        const snaps = await db.getAll(...refs);
        snaps.forEach((snap) => {
            if (snap.exists) {
                result.set(snap.id, snap.data());
            }
        });
    }
    return result;
}

async function deleteDmThreadAndMessages(db, dmRef) {
    const messagesRef = dmRef.collection('messages');
    while (true) {
        const snap = await messagesRef.limit(400).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
        await batch.commit();
        if (snap.size < 400) break;
    }
    await dmRef.delete().catch(() => {});
}

function extractTimestampMillis(data) {
    const ts = data.lastActiveTimestamp || data.createdAt;
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    if (typeof ts === 'string') {
        const parsed = Date.parse(ts);
        return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (typeof ts === 'number') return ts;
    return 0;
}

async function fetchActiveFriendSessions(db, friendIds) {
    const sessionsByFriend = new Map();
    if (!friendIds || friendIds.length === 0) return sessionsByFriend;

    const friendSet = new Set(friendIds);
    const idChunks = [];
    for (let i = 0; i < friendIds.length; i += 10) {
        idChunks.push(friendIds.slice(i, i + 10));
    }

    const recordRoom = (collectionName, gameType, buildPath) => (snap) => {
        snap.forEach((docSnap) => {
            const data = docSnap.data();
            if (!data) return;

            if (collectionName === 'voiceSessions') {
                if (['deleted', 'ended', 'finished'].includes(data.status)) return;
            } else {
                if (!['pending', 'playing'].includes(data.status)) return;
            }

            const playerIds = Array.isArray(data.playerUserIds) ? data.playerUserIds : [];
            const ts = extractTimestampMillis(data);
            const joinPath = buildPath(docSnap.id);

            playerIds.forEach((pid) => {
                if (!friendSet.has(pid)) return;
                const existing = sessionsByFriend.get(pid);
                if (!existing || ts >= existing.ts) {
                    sessionsByFriend.set(pid, {
                        sessionId: docSnap.id,
                        joinPath,
                        gameType,
                        ts,
                    });
                }
            });
        });
    };

    const queries = [];
    for (const chunk of idChunks) {
        queries.push(
            db.collection('voiceSessions').where('playerUserIds', 'array-contains-any', chunk).get()
                .then(recordRoom('voiceSessions', 'voice', (id) => `/game/voice-room/room?roomId=${id}`))
                .catch((err) => console.error('[FriendsAPI] voiceSessions query error:', err.message))
        );
        queries.push(
            db.collection('gameSessions').where('playerUserIds', 'array-contains-any', chunk).get()
                .then(recordRoom('gameSessions', 'who-is-spy', (id) => `/game/who-is-spy/room?roomId=${id}`))
                .catch((err) => console.error('[FriendsAPI] gameSessions query error:', err.message))
        );
        queries.push(
            db.collection('ludoSessions').where('playerUserIds', 'array-contains-any', chunk).get()
                .then(recordRoom('ludoSessions', 'ludo', (id) => `/game/ludo/room?roomId=${id}`))
                .catch((err) => console.error('[FriendsAPI] ludoSessions query error:', err.message))
        );
        queries.push(
            db.collection('jakaroSessions').where('playerUserIds', 'array-contains-any', chunk).get()
                .then(recordRoom('jakaroSessions', 'jakaro', (id) => `/game/jakaro/room?roomId=${id}`))
                .catch((err) => console.error('[FriendsAPI] jakaroSessions query error:', err.message))
        );
    }

    await Promise.all(queries);
    return sessionsByFriend;
}

class HttpError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function setupFriendRoutes(app, db, adminSdk) {
    // 1. SEARCH PLAYER BY 9-DIGIT DISPLAY ID (with fallback + self-heal for older accounts)
    app.get('/api/friends/search', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const displayId = String(req.query.displayId || '').trim();
        if (!/^\d{9}$/.test(displayId)) {
            return res.status(400).json({ error: 'Please enter a valid 9-digit user ID.' });
        }

        try {
            let targetDoc = null;
            const lookupSnap = await db.collection('displayIdToUid').doc(displayId).get();

            if (lookupSnap.exists && lookupSnap.data()?.uid) {
                const candidateSnap = await db.collection('userProfiles').doc(lookupSnap.data().uid).get();
                if (candidateSnap.exists && !candidateSnap.data()?.isDeleted) {
                    targetDoc = candidateSnap;
                }
            }

            // Fallback lookup for older accounts that lack a displayIdToUid mapping doc
            if (!targetDoc) {
                const fallbackSnap = await db.collection('userProfiles')
                    .where('displayId', '==', displayId)
                    .limit(1)
                    .get();

                if (!fallbackSnap.empty) {
                    const candidate = fallbackSnap.docs[0];
                    if (!candidate.data()?.isDeleted) {
                        targetDoc = candidate;
                        db.collection('displayIdToUid').doc(displayId)
                            .set({ uid: candidate.id }, { merge: true })
                            .catch(() => {});
                    }
                }
            }

            if (!targetDoc) {
                return res.status(404).json({ error: 'No player found with that ID.' });
            }

            if (targetDoc.id === uid) {
                return res.status(400).json({ error: "You can't add yourself as a friend.", code: 'SELF_SEARCH' });
            }

            const targetData = targetDoc.data();
            const callerDoc = await db.collection('userProfiles').doc(uid).get();
            const callerData = callerDoc.exists ? callerDoc.data() : {};

            const myBlocked = Array.isArray(callerData.blockedUsers) ? callerData.blockedUsers : [];
            const theirBlocked = Array.isArray(targetData.blockedUsers) ? targetData.blockedUsers : [];

            if (myBlocked.includes(targetDoc.id)) {
                return res.status(403).json({
                    error: 'You have blocked this player. Unblock them first to add them.',
                    code: 'BLOCKED_BY_ME'
                });
            }
            if (theirBlocked.includes(uid)) {
                return res.status(404).json({ error: 'No player found with that ID.' });
            }

            const myFriends = Array.isArray(callerData.friends) ? callerData.friends : [];
            const theirFriends = Array.isArray(targetData.friends) ? targetData.friends : [];
            const iHaveAdded = myFriends.includes(targetDoc.id);
            const theyHaveAdded = theirFriends.includes(uid);

            let relationship = 'none';
            if (iHaveAdded && theyHaveAdded) relationship = 'friends';
            else if (iHaveAdded) relationship = 'sent';
            else if (theyHaveAdded) relationship = 'received';

            return res.json({
                success: true,
                player: toPublicPlayerProfile(targetDoc.id, targetData),
                relationship,
            });
        } catch (error) {
            console.error('[Friends Search API] Error:', error);
            return res.status(500).json({ error: 'An error occurred while searching.' });
        }
    });

    // 2. LIST MUTUAL FRIENDS, INCOMING REQUESTS, SENT REQUESTS & LIVE ROOM STATUSES
    app.get('/api/friends/list', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;

        try {
            const [callerDoc, incomingSnap, dmsSnap] = await Promise.all([
                db.collection('userProfiles').doc(uid).get(),
                db.collection('userProfiles').where('friends', 'array-contains', uid).get(),
                db.collection('directMessages').where('participants', 'array-contains', uid).get(),
            ]);

            if (!callerDoc.exists) {
                return res.status(404).json({ error: 'User profile not found.' });
            }

            const callerData = callerDoc.data();
            const myFriends = new Set(Array.isArray(callerData.friends) ? callerData.friends : []);
            const myBlocked = new Set(Array.isArray(callerData.blockedUsers) ? callerData.blockedUsers : []);

            const dmByOtherId = new Map();
            dmsSnap.forEach((docSnap) => {
                const dmData = docSnap.data();
                const otherId = Array.isArray(dmData?.participants)
                    ? dmData.participants.find((p) => p !== uid)
                    : null;
                if (otherId && otherId !== OFFICIAL_BOT_ID) {
                    dmByOtherId.set(otherId, { id: docSnap.id, ...dmData });
                }
            });

            const profilesMap = new Map();
            const incomingIds = new Set();
            incomingSnap.forEach((docSnap) => {
                if (docSnap.id !== uid && docSnap.id !== OFFICIAL_BOT_ID) {
                    incomingIds.add(docSnap.id);
                    profilesMap.set(docSnap.id, docSnap.data());
                }
            });

            const missingIds = Array.from(myFriends).filter(
                (id) => id && id !== uid && id !== OFFICIAL_BOT_ID && !profilesMap.has(id)
            );
            const remainingMap = await getProfilesMap(db, missingIds);
            remainingMap.forEach((data, id) => profilesMap.set(id, data));

            const allCandidateIds = new Set([...myFriends, ...incomingIds]);
            const friends = [];
            const requestsReceived = [];
            const requestsSent = [];

            allCandidateIds.forEach((otherId) => {
                if (!otherId || otherId === uid || otherId === OFFICIAL_BOT_ID) return;
                const theirData = profilesMap.get(otherId);
                if (!theirData || theirData.isDeleted === true) return;

                const theirBlocked = Array.isArray(theirData.blockedUsers) ? theirData.blockedUsers : [];
                if (myBlocked.has(otherId) || theirBlocked.includes(uid)) return;

                const iHaveAdded = myFriends.has(otherId);
                const theirFriends = Array.isArray(theirData.friends) ? theirData.friends : [];
                const theyHaveAdded = theirFriends.includes(uid);

                const publicProfile = toPublicPlayerProfile(otherId, theirData);
                const existingDm = dmByOtherId.get(otherId);

                const entry = {
                    ...publicProfile,
                    dmId: existingDm?.id || getDmId(uid, otherId),
                    sessionId: null,
                    joinPath: null,
                    gameType: null,
                };

                if (iHaveAdded && theyHaveAdded) {
                    friends.push(entry);
                } else if (iHaveAdded && !theyHaveAdded) {
                    requestsSent.push(entry);
                } else if (!iHaveAdded && theyHaveAdded) {
                    requestsReceived.push(entry);
                }
            });

            const friendIds = friends.map((f) => f.id);
            const sessionsByFriend = await fetchActiveFriendSessions(db, friendIds);

            friends.forEach((friend) => {
                const activeSession = sessionsByFriend.get(friend.id);
                if (activeSession) {
                    friend.sessionId = activeSession.sessionId;
                    friend.joinPath = activeSession.joinPath;
                    friend.gameType = activeSession.gameType;
                }
            });

            friends.sort((a, b) => {
                const aInRoom = Boolean(a.sessionId);
                const bInRoom = Boolean(b.sessionId);
                if (aInRoom && !bInRoom) return -1;
                if (!aInRoom && bInRoom) return 1;
                return (a.username || '').localeCompare(b.username || '');
            });

            requestsReceived.sort((a, b) => (a.username || '').localeCompare(b.username || ''));
            requestsSent.sort((a, b) => (a.username || '').localeCompare(b.username || ''));

            return res.json({
                success: true,
                friends,
                requestsReceived,
                requestsSent,
            });
        } catch (error) {
            console.error('[Friends List API] Error:', error);
            return res.status(500).json({ error: 'Failed to load friends list.' });
        }
    });

    // 3. SEND FRIEND REQUEST (OR AUTO-BECOME MUTUAL FRIENDS IF OTHER ALREADY ADDED YOU)
    app.post('/api/friends/add', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

        if (!isValidTargetUserId(targetUserId, uid) || targetUserId === OFFICIAL_BOT_ID) {
            return res.status(400).json({ error: 'Invalid target user ID.' });
        }

        try {
            const myRef = db.collection('userProfiles').doc(uid);
            const targetRef = db.collection('userProfiles').doc(targetUserId);
            const dmRef = db.collection('directMessages').doc(getDmId(uid, targetUserId));

            let resultStatus = 'sent';

            await db.runTransaction(async (t) => {
                const [myDoc, targetDoc, dmDoc] = await Promise.all([
                    t.get(myRef),
                    t.get(targetRef),
                    t.get(dmRef),
                ]);

                if (!myDoc.exists) throw new HttpError(404, 'Your profile was not found.');
                if (!targetDoc.exists || targetDoc.data()?.isDeleted) {
                    throw new HttpError(404, 'Target player was not found.');
                }

                const myData = myDoc.data();
                const targetData = targetDoc.data();

                const myBlocked = Array.isArray(myData.blockedUsers) ? myData.blockedUsers : [];
                const theirBlocked = Array.isArray(targetData.blockedUsers) ? targetData.blockedUsers : [];

                if (myBlocked.includes(targetUserId)) {
                    throw new HttpError(403, 'You have blocked this player. Unblock them first to add them.');
                }
                if (theirBlocked.includes(uid)) {
                    throw new HttpError(403, 'Unable to add this player.');
                }

                const myFriends = Array.isArray(myData.friends) ? myData.friends : [];
                const theirFriends = Array.isArray(targetData.friends) ? targetData.friends : [];

                const alreadyAddedByMe = myFriends.includes(targetUserId);
                const theyHaveAddedMe = theirFriends.includes(uid);
                const isNowMutual = theyHaveAddedMe;

                resultStatus = isNowMutual ? 'friends' : 'sent';

                t.update(myRef, {
                    friends: adminSdk.firestore.FieldValue.arrayUnion(targetUserId),
                });

                const myName = myData.username || 'Player';
                const targetName = targetData.username || 'Player';
                const participantInfo = {
                    [uid]: { username: myName, photoURL: myData.photoURL || null },
                    [targetUserId]: { username: targetName, photoURL: targetData.photoURL || null },
                };

                const nowServerTs = adminSdk.firestore.FieldValue.serverTimestamp();

                if (!dmDoc.exists) {
                    t.set(dmRef, {
                        participants: [uid, targetUserId],
                        participantInfo,
                        lastMessageSentAt: nowServerTs,
                        lastMessageText: isNowMutual ? 'You are now friends!' : 'Sent you a friend request',
                        lastMessageSenderId: isNowMutual ? 'system' : uid,
                        unreadCounts: {
                            [uid]: 0,
                            [targetUserId]: 1,
                        },
                        friendStatus: isNowMutual ? 'friends' : 'pending',
                        friendRequestFrom: isNowMutual ? null : uid,
                    });
                } else {
                    const dmData = dmDoc.data() || {};
                    const dmUpdates = {
                        participants: [uid, targetUserId],
                        participantInfo,
                        friendStatus: isNowMutual ? 'friends' : 'pending',
                        friendRequestFrom: isNowMutual ? null : (dmData.friendRequestFrom || uid),
                    };

                    if (!alreadyAddedByMe) {
                        if (isNowMutual) {
                            if (!dmData.lastMessageText || dmData.friendStatus === 'pending' || dmData.friendStatus === 'none') {
                                dmUpdates.lastMessageText = 'You are now friends!';
                                dmUpdates.lastMessageSenderId = 'system';
                            }
                            dmUpdates.lastMessageSentAt = nowServerTs;
                            dmUpdates[`unreadCounts.${uid}`] = 0;
                            dmUpdates[`unreadCounts.${targetUserId}`] = adminSdk.firestore.FieldValue.increment(1);
                        } else {
                            dmUpdates.lastMessageText = 'Sent you a friend request';
                            dmUpdates.lastMessageSenderId = uid;
                            dmUpdates.lastMessageSentAt = nowServerTs;
                            dmUpdates.friendRequestFrom = uid;
                            dmUpdates[`unreadCounts.${uid}`] = 0;
                            dmUpdates[`unreadCounts.${targetUserId}`] = adminSdk.firestore.FieldValue.increment(1);
                        }
                    }

                    t.update(dmRef, dmUpdates);
                }
            });

            return res.json({
                success: true,
                status: resultStatus,
            });
        } catch (error) {
            if (error instanceof HttpError) {
                return res.status(error.status).json({ error: error.message, code: error.code });
            }
            console.error('[Friends Add API] Error:', error);
            return res.status(500).json({ error: 'Could not send friend request.' });
        }
    });

    // 4. ACCEPT INCOMING FRIEND REQUEST
    app.post('/api/friends/accept', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

        if (!isValidTargetUserId(targetUserId, uid) || targetUserId === OFFICIAL_BOT_ID) {
            return res.status(400).json({ error: 'Invalid target user ID.' });
        }

        try {
            const myRef = db.collection('userProfiles').doc(uid);
            const targetRef = db.collection('userProfiles').doc(targetUserId);
            const dmRef = db.collection('directMessages').doc(getDmId(uid, targetUserId));

            let requestNoLongerActive = false;

            await db.runTransaction(async (t) => {
                const [myDoc, targetDoc, dmDoc] = await Promise.all([
                    t.get(myRef),
                    t.get(targetRef),
                    t.get(dmRef),
                ]);

                if (!myDoc.exists) throw new HttpError(404, 'Your profile was not found.');
                if (!targetDoc.exists || targetDoc.data()?.isDeleted) {
                    throw new HttpError(404, 'Target player was not found.');
                }

                const myData = myDoc.data();
                const targetData = targetDoc.data();

                const myBlocked = Array.isArray(myData.blockedUsers) ? myData.blockedUsers : [];
                const theirBlocked = Array.isArray(targetData.blockedUsers) ? targetData.blockedUsers : [];

                if (myBlocked.includes(targetUserId)) {
                    throw new HttpError(403, 'You have blocked this player. Unblock them first.');
                }
                if (theirBlocked.includes(uid)) {
                    throw new HttpError(403, 'Unable to accept this request.');
                }

                const theirFriends = Array.isArray(targetData.friends) ? targetData.friends : [];
                if (!theirFriends.includes(uid)) {
                    requestNoLongerActive = true;
                    if (dmDoc.exists && dmDoc.data()?.friendStatus === 'pending') {
                        t.update(dmRef, { friendStatus: 'none', friendRequestFrom: null });
                    }
                    return;
                }

                t.update(myRef, {
                    friends: adminSdk.firestore.FieldValue.arrayUnion(targetUserId),
                });

                const myName = myData.username || 'Player';
                const targetName = targetData.username || 'Player';
                const participantInfo = {
                    [uid]: { username: myName, photoURL: myData.photoURL || null },
                    [targetUserId]: { username: targetName, photoURL: targetData.photoURL || null },
                };

                const nowServerTs = adminSdk.firestore.FieldValue.serverTimestamp();

                if (!dmDoc.exists) {
                    t.set(dmRef, {
                        participants: [uid, targetUserId],
                        participantInfo,
                        lastMessageSentAt: nowServerTs,
                        lastMessageText: 'You are now friends!',
                        lastMessageSenderId: 'system',
                        unreadCounts: {
                            [uid]: 0,
                            [targetUserId]: 1,
                        },
                        friendStatus: 'friends',
                        friendRequestFrom: null,
                    });
                } else {
                    const dmData = dmDoc.data() || {};
                    const dmUpdates = {
                        participants: [uid, targetUserId],
                        participantInfo,
                        friendStatus: 'friends',
                        friendRequestFrom: null,
                        [`unreadCounts.${uid}`]: 0,
                    };

                    if (!dmData.lastMessageText || dmData.friendStatus === 'pending' || dmData.friendStatus === 'none') {
                        dmUpdates.lastMessageText = 'You are now friends!';
                        dmUpdates.lastMessageSenderId = 'system';
                        dmUpdates.lastMessageSentAt = nowServerTs;
                    }

                    t.update(dmRef, dmUpdates);
                }
            });

            if (requestNoLongerActive) {
                return res.status(400).json({ error: 'Friend request is no longer active.' });
            }

            return res.json({ success: true, status: 'friends' });
        } catch (error) {
            if (error instanceof HttpError) {
                return res.status(error.status).json({ error: error.message, code: error.code });
            }
            console.error('[Friends Accept API] Error:', error);
            return res.status(500).json({ error: 'Could not accept friend request.' });
        }
    });

    // 5. MUTUAL UNFRIEND / DECLINE / CANCEL REQUEST + OPTIONAL FULL CHAT & MESSAGE THREAD DELETION
    app.post('/api/friends/unfriend', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';
        const deleteChat = Boolean(req.body?.deleteChat);

        if (!isValidTargetUserId(targetUserId, uid)) {
            return res.status(400).json({ error: 'Invalid target user ID.' });
        }

        try {
            const dmRef = db.collection('directMessages').doc(getDmId(uid, targetUserId));

            // Official announcement chat can be deleted, but official_bot is not a friend entity
            if (targetUserId === OFFICIAL_BOT_ID) {
                if (!deleteChat) {
                    return res.status(400).json({ error: 'Official account cannot be unfriended.' });
                }
                await deleteDmThreadAndMessages(db, dmRef);
                return res.json({ success: true, unfriended: false, chatDeleted: true });
            }

            const myRef = db.collection('userProfiles').doc(uid);
            const targetRef = db.collection('userProfiles').doc(targetUserId);

            let shouldCleanupSyntheticPendingDm = false;

            await db.runTransaction(async (t) => {
                const [myDoc, targetDoc, dmDoc] = await Promise.all([
                    t.get(myRef),
                    t.get(targetRef),
                    t.get(dmRef),
                ]);

                if (myDoc.exists) {
                    t.update(myRef, {
                        friends: adminSdk.firestore.FieldValue.arrayRemove(targetUserId),
                    });
                }

                if (targetDoc.exists) {
                    t.update(targetRef, {
                        friends: adminSdk.firestore.FieldValue.arrayRemove(uid),
                    });
                }

                if (!deleteChat && dmDoc.exists) {
                    const dmData = dmDoc.data() || {};
                    if (dmData.friendStatus === 'pending') {
                        shouldCleanupSyntheticPendingDm = true;
                    }
                    t.update(dmRef, {
                        friendStatus: 'none',
                        friendRequestFrom: null,
                    });
                }
            });

            let chatDeleted = false;
            if (deleteChat) {
                await rejectOrCancelProposalsForDm(db, adminSdk, dmRef.id, {
                    reason: 'rejected',
                    writeSystemMessage: false,
                });
                await deleteDmThreadAndMessages(db, dmRef);
                chatDeleted = true;
            } else if (shouldCleanupSyntheticPendingDm) {
                // If no actual messages exist yet on a cancelled/declined pending request, remove the empty request thread
                const msgSnap = await dmRef.collection('messages').limit(1).get();
                if (msgSnap.empty) {
                    await dmRef.delete().catch(() => {});
                    chatDeleted = true;
                }
            }

            return res.json({
                success: true,
                unfriended: true,
                chatDeleted,
            });
        } catch (error) {
            console.error('[Friends Unfriend API] Error:', error);
            return res.status(500).json({ error: 'Failed to remove friend.' });
        }
    });

    // 6. SERVER-SIDE BLOCK USER
    app.post('/api/friends/block', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

        if (!isValidTargetUserId(targetUserId, uid) || targetUserId === OFFICIAL_BOT_ID) {
            return res.status(400).json({ error: 'Invalid target user ID.' });
        }

        try {
            await db.collection('userProfiles').doc(uid).update({
                blockedUsers: adminSdk.firestore.FieldValue.arrayUnion(targetUserId),
            });
            return res.json({ success: true });
        } catch (error) {
            console.error('[Friends Block API] Error:', error);
            return res.status(500).json({ error: 'Could not block user.' });
        }
    });

    // 7. SERVER-SIDE UNBLOCK USER
    app.post('/api/friends/unblock', async (req, res) => {
        const decoded = await verifyAuth(req, adminSdk);
        if (!decoded) return res.status(401).json({ error: 'Unauthorized' });

        const uid = decoded.uid;
        const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

        if (!isValidTargetUserId(targetUserId, uid) || targetUserId === OFFICIAL_BOT_ID) {
            return res.status(400).json({ error: 'Invalid target user ID.' });
        }

        try {
            await db.collection('userProfiles').doc(uid).update({
                blockedUsers: adminSdk.firestore.FieldValue.arrayRemove(targetUserId),
            });
            return res.json({ success: true });
        } catch (error) {
            console.error('[Friends Unblock API] Error:', error);
            return res.status(500).json({ error: 'Could not unblock user.' });
        }
    });
}

module.exports = { setupFriendRoutes };

