// cpProposalHelper.js — Shared CP Ring Proposal pricing, Aura calculation, and 24-hour auto-expiry helpers

const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Canonical prices for all CP rings (matches SERVER_RINGS and src/lib/rings.ts)
const RING_PRICES = {
    ring_1: 4444,
    ring_2: 7777,
    ring_3: 88888,
    ring_4: 111111,
    ring_5: 250000,
    ring_6: 300000,
    ring_7: 500000,
    ring_8: 0, // Family event chest reward
    ring_9: 0, // Family event chest reward
    ring_10: 275000,
    ring_11: 1000000,
    'ring:rose': 5000,
    'ring:clover': 25000,
    'ring:bunny': 50000,
    'ring:whale': 50000,
    'ring:cat': 50000,
    'ring:panda': 50000,
    'ring:teddy': 50000,
    'ring:moon': 5000,
    'ring:dragon': 2000000,
    'ring:butterfly': 600000,
    'ring:planet': 600000,
    'ring:blossom': 500000,
    'ring:crown': 700000,
    'ring:ruby': 700000,
    'ring:amethyst': 500000,
    'ring:phoenix': 800000,
    'ring:sapphire': 1500000,
    'ring:trident': 400000,
    'ring:wyrm': 500000,
    'ring:raven': 450000,
    'ring:hourglass': 300000,
    'ring:fairy': 350000,
    'ring:wolf': 400000,
    'ring:rosedome': 250000,
    'ring:koi': 300000,
    'ring:angel': 350000,
    'ring:castle': 400000,
    'ring:snowflake': 300000,
    'ring:sakura': 250000,
    'ring:galaxy': 450000,
    'ring:deer': 250000,
    'ring:swans': 350000,
    'ring:golddragon': 500000,
    'ring:angeldevil': 5000,
    'ring:lavacrystal': 5000,
    'ring:fireflyheart': 5000,
    'ring:twinkoi': 5000,
    'ring:galaxystar': 5000,
};

const RING_NAMES = {
    ring_1: 'Glow Ring',
    ring_2: 'Baby Ring',
    ring_3: 'Flower Ring',
    ring_4: 'Sapphire Ring',
    ring_5: 'Heart Ring',
    ring_6: 'Palace Ring',
    ring_7: 'Sakura Ring',
    ring_8: 'Galaxy Ring',
    ring_9: 'Red Ring',
    ring_10: 'Aesthetic Ring',
    ring_11: 'Crown Ring',
    'ring:rose': 'Rose Ring',
    'ring:clover': 'Clover Ring',
    'ring:bunny': "Bunny's Promise",
    'ring:whale': "Ocean's Whisper",
    'ring:cat': 'Midnight Purr',
    'ring:panda': 'Forever Bamboo',
    'ring:teddy': "Teddy's Heart",
    'ring:moon': 'Moonbound',
    'ring:dragon': "Dragon's Galaxy",
    'ring:butterfly': 'Butterfly Heart',
    'ring:planet': 'Lunar Orbit',
    'ring:blossom': 'Blossom Heart',
    'ring:crown': 'Royal Crown',
    'ring:ruby': 'Ruby Rose',
    'ring:amethyst': 'Amethyst Wings',
    'ring:phoenix': 'Fire & Ice',
    'ring:sapphire': 'Sapphire Crown',
    'ring:trident': 'Ocean Trident',
    'ring:wyrm': 'Celestial Wyrm',
    'ring:raven': 'Blood Moon Raven',
    'ring:hourglass': 'Timeless',
    'ring:fairy': 'Moon Fairy',
    'ring:wolf': 'Frost Wolf',
    'ring:rosedome': 'Enchanted Rose',
    'ring:koi': 'Twin Koi',
    'ring:angel': "Angel's Heart",
    'ring:castle': 'Crimson Castle',
    'ring:snowflake': 'Winter Crown',
    'ring:sakura': 'Sakura Lantern',
    'ring:galaxy': 'Galaxy Orbit',
    'ring:deer': 'Crystal Stag',
    'ring:swans': 'Swan Lake',
    'ring:golddragon': 'Golden Dragon',
    'ring:angeldevil': 'Angel & Devil',
    'ring:lavacrystal': 'Lava Crystal',
    'ring:fireflyheart': 'Firefly Heart',
    'ring:twinkoi': 'Koi Embrace',
    'ring:galaxystar': 'Galaxy Star',
};

function getRingPrice(ringId) {
    return RING_PRICES[String(ringId)] || 0;
}

function getRingName(ringId) {
    return RING_NAMES[String(ringId)] || 'CP Ring';
}

function calculateRingAuraGain(ringId) {
    const price = getRingPrice(ringId);
    return price > 0 ? Math.floor(price / 5) : 0;
}

function extractTimestampMillis(value) {
    if (!value) return null;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    if (typeof value._seconds === 'number') return value._seconds * 1000;
    return null;
}

function resolveProposalExpiresAt(msgData, proposalData) {
    if (typeof proposalData?.expiresAt === 'number' && Number.isFinite(proposalData.expiresAt)) {
        return proposalData.expiresAt;
    }
    if (typeof msgData?.expiresAt === 'number' && Number.isFinite(msgData.expiresAt)) {
        return msgData.expiresAt;
    }
    const createdMs = extractTimestampMillis(proposalData?.createdAt)
        || extractTimestampMillis(msgData?.createdAtMs)
        || extractTimestampMillis(msgData?.sentAt);
    return createdMs ? createdMs + PROPOSAL_TTL_MS : null;
}

/**
 * Applies the same Aura / XP / Supporter progression to a ring receiver as receiving a gift.
 * Only called when the ring is actually accepted (or gifted inside an existing CP).
 */
function applyReceiverRingAuraWrites(t, { db, adminSdk, receiverRef, receiverData, senderId, senderData, ringId, auraGain, type = 'received_cp_ring' }) {
    if (!auraGain || auraGain <= 0) {
        return {};
    }

    const xpIncrease = auraGain * 20;
    const currentXp = Number(receiverData?.xp) || 0;
    const newXp = currentXp + xpIncrease;
    const calculatedLevel = Math.floor(Math.sqrt(newXp / 100)) + 1;
    const newLevel = Math.max(Number(receiverData?.level) || 1, calculatedLevel);

    const supporterRef = receiverRef.collection('supporters').doc(senderId);
    t.set(supporterRef, {
        senderId,
        senderName: senderData?.username || 'Someone',
        senderPhotoURL: senderData?.photoURL || null,
        totalAuraGiven: adminSdk.firestore.FieldValue.increment(auraGain),
        lastGiftAt: adminSdk.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    return {
        textAura: adminSdk.firestore.FieldValue.increment(auraGain),
        aura: adminSdk.firestore.FieldValue.increment(auraGain),
        auraToday: adminSdk.firestore.FieldValue.increment(auraGain),
        xp: newXp,
        level: newLevel,
    };
}

/**
 * Idempotently expires (or force-cancels) a pending CP proposal inside a Firestore transaction,
 * returning the escrowed ring to the sender's ownedRings and unlocking pendingCpProposal.
 * Grants ZERO aura to anyone.
 */
async function expireProposalByIds(db, adminSdk, {
    proposalId,
    dmId,
    messageId,
    reason = 'expired',
    force = false,
    nowMs = Date.now(),
    writeSystemMessage = true,
    systemTextOverride = null,
}) {
    const resolvedProposalId = proposalId || messageId;
    const resolvedMsgIdParam = messageId || proposalId;
    if (!resolvedProposalId && (!dmId || !resolvedMsgIdParam)) {
        return { processed: false, reason: 'missing_ids' };
    }

    let result = { processed: false, reason: 'unknown' };

    await db.runTransaction(async (t) => {
        const proposalRef = resolvedProposalId ? db.collection('cpProposals').doc(resolvedProposalId) : null;
        const proposalDoc = proposalRef ? await t.get(proposalRef) : null;
        const proposalData = proposalDoc && proposalDoc.exists ? proposalDoc.data() : null;

        const resolvedDmId = dmId || proposalData?.dmId || null;
        const resolvedMessageId = resolvedMsgIdParam || proposalData?.messageId || resolvedProposalId;

        const dmRef = resolvedDmId ? db.collection('directMessages').doc(resolvedDmId) : null;
        const msgRef = (dmRef && resolvedMessageId) ? dmRef.collection('messages').doc(resolvedMessageId) : null;

        const [dmDoc, msgDoc] = await Promise.all([
            dmRef ? t.get(dmRef) : Promise.resolve(null),
            msgRef ? t.get(msgRef) : Promise.resolve(null),
        ]);

        const msgData = msgDoc && msgDoc.exists ? msgDoc.data() : null;

        if (!proposalData && !msgData) {
            result = { processed: false, reason: 'not_found' };
            return;
        }

        if (msgData && msgData.type !== 'cp_proposal') {
            result = { processed: false, reason: 'not_proposal' };
            return;
        }

        const resolvedSenderId = proposalData?.senderId || msgData?.senderId || null;
        if (!resolvedSenderId) {
            result = { processed: false, reason: 'missing_sender' };
            return;
        }

        const senderRef = db.collection('userProfiles').doc(resolvedSenderId);
        const senderDoc = await t.get(senderRef);
        const senderData = senderDoc.exists ? (senderDoc.data() || {}) : null;

        const currentStatus = msgData?.status || proposalData?.status || 'pending';
        if (currentStatus !== 'pending') {
            // Self-heal stale pending markers without returning the ring again
            if (proposalDoc && proposalDoc.exists && (
                proposalData.pendingExpiresAt !== undefined ||
                proposalData.pendingReceiverId !== undefined ||
                proposalData.pendingDmId !== undefined
            )) {
                t.update(proposalRef, {
                    pendingExpiresAt: adminSdk.firestore.FieldValue.delete(),
                    pendingReceiverId: adminSdk.firestore.FieldValue.delete(),
                    pendingDmId: adminSdk.firestore.FieldValue.delete(),
                });
            }
            if (senderDoc.exists && senderData?.pendingCpProposal?.proposalId === resolvedProposalId) {
                t.update(senderRef, {
                    pendingCpProposal: adminSdk.firestore.FieldValue.delete(),
                });
            }
            result = { processed: false, status: currentStatus, alreadyResolved: true };
            return;
        }

        const expiresAt = resolveProposalExpiresAt(msgData, proposalData);
        if (!force) {
            if (!expiresAt) {
                result = { processed: false, reason: 'no_expiry' };
                return;
            }
            if (nowMs < expiresAt) {
                result = { processed: false, reason: 'not_expired_yet', expiresAt };
                return;
            }
        }

        const finalStatus = reason === 'rejected' ? 'rejected' : 'expired';
        const ringId = proposalData?.ringId || msgData?.ringId || null;

        if (senderDoc.exists) {
            const senderUpdates = {};
            if (ringId) {
                const currentOwned = Array.isArray(senderData.ownedRings) ? senderData.ownedRings : [];
                senderUpdates.ownedRings = [...currentOwned, String(ringId)];
            }
            if (senderData?.pendingCpProposal?.proposalId === resolvedProposalId) {
                senderUpdates.pendingCpProposal = adminSdk.firestore.FieldValue.delete();
            }
            if (Object.keys(senderUpdates).length > 0) {
                t.update(senderRef, senderUpdates);
            }
        }

        if (msgDoc && msgDoc.exists) {
            t.update(msgRef, {
                status: finalStatus,
                resolvedAt: nowMs,
                ...(finalStatus === 'expired' ? { expiredAt: nowMs } : {}),
            });
        }

        if (proposalDoc && proposalDoc.exists) {
            t.update(proposalRef, {
                status: finalStatus,
                resolvedAt: nowMs,
                pendingExpiresAt: adminSdk.firestore.FieldValue.delete(),
                pendingReceiverId: adminSdk.firestore.FieldValue.delete(),
                pendingDmId: adminSdk.firestore.FieldValue.delete(),
            });
        }

        if (dmDoc && dmDoc.exists) {
            t.update(dmRef, {
                lastMessageText: finalStatus === 'expired'
                    ? '⏰ CP proposal expired (ring returned)'
                    : '💍 CP proposal rejected (ring returned)',
                lastMessageSentAt: adminSdk.firestore.FieldValue.serverTimestamp(),
                lastMessageSenderId: 'system',
            });

            if (writeSystemMessage) {
                const sysMsgRef = dmRef.collection('messages').doc();
                const sysText = systemTextOverride || (
                    finalStatus === 'expired'
                        ? '⏰ CP proposal expired after 24 hours. Ring has been returned to the sender.'
                        : 'Proposal was rejected. Ring has been returned.'
                );
                t.set(sysMsgRef, {
                    senderId: 'system',
                    text: sysText,
                    type: 'text',
                    sentAt: adminSdk.firestore.FieldValue.serverTimestamp(),
                });
            }
        }

        result = {
            processed: true,
            status: finalStatus,
            ringId: ringId ? String(ringId) : null,
            senderId: resolvedSenderId,
            receiverId: proposalData?.receiverId || null,
            dmId: resolvedDmId,
        };
    });

    return result;
}

/**
 * Scans due CP proposals whose 24-hour timer has elapsed and expires them.
 * Uses a single-field inequality query on pendingExpiresAt (no composite index needed).
 * Loops in batches of 100 so a once-daily sweep clears all overdue proposals in one run.
 */
async function expireAllDueProposals(db, adminSdk, nowMs = Date.now()) {
    const BATCH_LIMIT = 100;
    const MAX_BATCHES = 25;
    let totalScanned = 0;
    let totalExpired = 0;

    for (let batchIdx = 0; batchIdx < MAX_BATCHES; batchIdx++) {
        const dueSnap = await db.collection('cpProposals')
            .where('pendingExpiresAt', '<=', nowMs)
            .limit(BATCH_LIMIT)
            .get();

        if (dueSnap.empty) {
            break;
        }

        totalScanned += dueSnap.size;
        let batchExpired = 0;

        for (const docSnap of dueSnap.docs) {
            const data = docSnap.data() || {};
            try {
                const outcome = await expireProposalByIds(db, adminSdk, {
                    proposalId: docSnap.id,
                    dmId: data.dmId,
                    messageId: data.messageId,
                    nowMs,
                });
                if (outcome.processed) {
                    batchExpired++;
                    totalExpired++;
                }
            } catch (err) {
                console.error(`[CP Proposal Expiry] Failed expiring proposal ${docSnap.id}:`, err.message);
            }
        }

        if (dueSnap.size < BATCH_LIMIT || batchExpired === 0) {
            break;
        }
    }

    return { scanned: totalScanned, expired: totalExpired };
}

/**
 * Cancels and refunds any pending CP proposal in a DM thread (used when deleting DM thread / unfriending).
 */
async function rejectOrCancelProposalsForDm(db, adminSdk, dmId, options = {}) {
    if (!dmId) return { cancelled: 0 };

    const [propSnap, legacyMsgSnap] = await Promise.all([
        db.collection('cpProposals').where('pendingDmId', '==', dmId).limit(20).get(),
        db.collection('directMessages').doc(dmId).collection('messages').where('type', '==', 'cp_proposal').limit(20).get(),
    ]);

    const candidates = new Map();
    propSnap.forEach((docSnap) => {
        const data = docSnap.data() || {};
        candidates.set(docSnap.id, {
            proposalId: docSnap.id,
            messageId: data.messageId || docSnap.id,
        });
    });
    legacyMsgSnap.forEach((docSnap) => {
        const data = docSnap.data() || {};
        if (data.status === 'pending') {
            const pid = data.proposalId || docSnap.id;
            if (!candidates.has(pid)) {
                candidates.set(pid, {
                    proposalId: pid,
                    messageId: docSnap.id,
                });
            }
        }
    });

    if (candidates.size === 0) return { cancelled: 0 };

    let cancelled = 0;
    for (const candidate of candidates.values()) {
        try {
            const outcome = await expireProposalByIds(db, adminSdk, {
                proposalId: candidate.proposalId,
                dmId,
                messageId: candidate.messageId,
                reason: options.reason || 'rejected',
                force: true,
                writeSystemMessage: options.writeSystemMessage !== undefined ? options.writeSystemMessage : false,
                systemTextOverride: options.systemTextOverride || null,
            });
            if (outcome.processed) {
                cancelled++;
            }
        } catch (err) {
            console.error(`[CP Proposal DM Cleanup] Failed cleaning proposal ${candidate.proposalId}:`, err.message);
        }
    }

    return { cancelled };
}

module.exports = {
    PROPOSAL_TTL_MS,
    RING_PRICES,
    RING_NAMES,
    getRingPrice,
    getRingName,
    calculateRingAuraGain,
    extractTimestampMillis,
    resolveProposalExpiresAt,
    applyReceiverRingAuraWrites,
    expireProposalByIds,
    expireAllDueProposals,
    rejectOrCancelProposalsForDm,
};
