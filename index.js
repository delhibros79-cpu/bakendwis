require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require("socket.io");
const admin = require("firebase-admin");
const { AccessToken, RoomServiceClient } = require('livekit-server-sdk');
const cron = require('node-cron');

const serviceAccount = require("./serviceAccountKey.json");
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});
const db = admin.firestore();

const { startCronJobs } = require('./cronJobs');
startCronJobs(db);

const {
    PROPOSAL_TTL_MS,
    RING_PRICES,
    calculateRingAuraGain,
    extractTimestampMillis,
    resolveProposalExpiresAt,
    applyReceiverRingAuraWrites,
    expireProposalByIds,
} = require('./cpProposalHelper');
const { getIstDateString, claimDailyGameTask } = require('./dailyTaskHelper');

const { startGreedyGameLoop, registerGreedyGameHandlers } = require('./greedyGameServer');
const { startFruitGreedyGameLoop, registerFruitGreedyGameHandlers } = require('./fruitGreedyGameServer');
const { registerSuperSlotHandlers } = require('./superSlotGameServer');
const { registerBingoHandlers } = require('./bingoGameServer');
const { registerTicTacToeHandlers } = require('./ticTacToeServer');
const { setupJakaroRoutes, registerJakaroHandlers } = require('./jakaroGameServer');

const { runGameOrchestrator } = require('./gameOrchestrator');
const { registerVoiceRoomHandlers, startHeartbeatSweep, activeRoomRAM, invalidateRoomRAM, invalidateAllRoomRAM } = require('./voiceRoomHandler');
const { setupLudoRoutes, registerLudoSocketHandlers } = require('./ludoHandler');
const { setupCoinSellerRoutes } = require('./coinSellerHandler');
const datingRouter = require('./datingHandler');
let roomService = null;
try {
    roomService = new RoomServiceClient(
        process.env.LIVEKIT_URL,
        process.env.LIVEKIT_API_KEY,
        process.env.LIVEKIT_API_SECRET
    );
} catch (e) {
    console.error("Failed to initialize LiveKit RoomServiceClient:", e);
}

const { 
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
} = require('./botManager');

const SERVER_FRAMES = [
    { id: '1', name: "Apple", weeklyPrice: 500 },
    { id: '2', name: "Blue", weeklyPrice: 1000 },
    { id: '3', name: "Cake", weeklyPrice: 1500 },
    { id: '4', name: "Cat", weeklyPrice: 2000 },
    { id: '5', name: "Cat 2", weeklyPrice: 2500 },
    { id: '6', name: "Cool", weeklyPrice: 3000 },
    { id: '7', name: "Dusky", weeklyPrice: 3500 },
    { id: '8', name: "Fire", weeklyPrice: 4000 },
    { id: '9', name: "Fool", weeklyPrice: 4500 },
    { id: '10', name: "Frog", weeklyPrice: 5000 },
    { id: '11', name: "Galaxy", weeklyPrice: 5500 },
    { id: '12', name: "Heart", weeklyPrice: 6000 },
    { id: '13', name: "Moon", weeklyPrice: 6500 },
    { id: '14', name: "Mouse", weeklyPrice: 7000 },
    { id: '15', name: "Ring", weeklyPrice: 7500 },
    { id: '16', name: "Ring 2", weeklyPrice: 8000 },
    { id: '17', name: "Sky", weeklyPrice: 8500 },
    { id: '18', name: "X Frame", weeklyPrice: 9000 },
    { id: '19', name: "Aura", weeklyPrice: 9500 },
    { id: '20', name: "Bubble", weeklyPrice: 10000 },
    { id: '22', name: "Pankh", weeklyPrice: 11000 },
    { id: '23', name: "Pankh 2", weeklyPrice: 11500 },
    { id: '25', name: "Diamond", weeklyPrice: 12500 },
    { id: '26', name: "VIP", weeklyPrice: 13000 },
    { id: '27', name: "VIP 2", weeklyPrice: 13500 },
    { id: '29', name: "Eagle", weeklyPrice: 14000 },
    { id: '30', name: "Gold", weeklyPrice: 14500 },
    { id: '31', name: "Red Gold", weeklyPrice: 15000 },
    { id: '32', name: "Greency", weeklyPrice: 15500 },
    {"id":"gold","name":"Gold Ring","weeklyPrice":500},
    {"id":"ocean","name":"Tide","weeklyPrice":1500},
    {"id":"royal","name":"Royal","weeklyPrice":1500},
    {"id":"lotus","name":"Lotus","weeklyPrice":2000},
    {"id":"sakura","name":"Sakura","weeklyPrice":2000},
    {"id":"autumn","name":"Autumn","weeklyPrice":2200},
    {"id":"fire","name":"Blaze","weeklyPrice":2500},
    {"id":"neon","name":"Neon","weeklyPrice":3000},
    {"id":"party-bunny","name":"Party Bunny","weeklyPrice":0},
    {"id":"maple-dream","name":"Maple Dream","weeklyPrice":0},
    {"id":"tide-spirit","name":"Tide Spirit","weeklyPrice":0},
    {"id":"cyber-cat","name":"Cyber Cat","weeklyPrice":0},
    {"id":"butterfly","name":"Butterfly Dream","weeklyPrice":30000},
    {"id":"vip-dragon","name":"Dragon Sovereign","weeklyPrice":0},
    {"id":"ruby-wings","name":"Ruby Wings","weeklyPrice":0},
    {"id":"winged-stone","name":"Winged Stone","weeklyPrice":0},
    {"id":"winged-stone-c1","name":"Winged Stone C1","weeklyPrice":0},
    {"id":"winged-stone-c2","name":"Winged Stone C2","weeklyPrice":0},
    {"id":"winged-stone-c3","name":"Winged Stone C3","weeklyPrice":0},
    {"id":"winged-stone-c4","name":"Winged Stone C4","weeklyPrice":0},
    {"id":"winged-stone-c5","name":"Winged Stone C5","weeklyPrice":0},
    {"id":"winged-stone-c6","name":"Winged Stone C6","weeklyPrice":0},
    {"id":"winged-stone-c7","name":"Winged Stone C7","weeklyPrice":0},
    {"id":"winged-stone-c8","name":"Winged Stone C8","weeklyPrice":0},
    {"id":"winged-stone-c9","name":"Winged Stone C9","weeklyPrice":0},
    {"id":"winged-stone-c10","name":"Winged Stone C10","weeklyPrice":0},
    {"id":"fire-crest","name":"Fire Crest","weeklyPrice":0},
    {"id":"gulshan","name":"Gulshan","weeklyPrice":0},
    {"id":"neon-bunny","name":"Neon Bunny DJ","weeklyPrice":0},
    {"id":"gaming-pro","name":"Gaming Pro","weeklyPrice":0},
    {"id":"flame-wing","name":"Flame Wing","weeklyPrice":0},
    {"id":"frost-wing","name":"Frost Wing","weeklyPrice":0},
    {"id":"dragon-legend","name":"Dragon Legend","weeklyPrice":50000},
    {"id":"moon-fox","name":"Moon Fox","weeklyPrice":50000},
    {"id":"deer-heart","name":"Deer Heart","weeklyPrice":40000},
    {"id":"oni-samurai","name":"Oni Samurai","weeklyPrice":50000},
    {"id":"sky-temple","name":"Sky Temple","weeklyPrice":50000},
    {"id":"streak-spark","name":"Streak Spark","weeklyPrice":50000},
    {"id":"streak-blaze","name":"Streak Blaze","weeklyPrice":50000},
    {"id":"streak-inferno","name":"Streak Inferno","weeklyPrice":50000},
    {"id":"night-owl","name":"Night Owl","weeklyPrice":50000},
    {"id":"pro-gamer","name":"Pro Gamer","weeklyPrice":50000},
    {"id":"pari","name":"Pari","weeklyPrice":50000},
    {"id":"croc","name":"Croc","weeklyPrice":50000},
    {"id":"rich","name":"Rich","weeklyPrice":50000},
    {"id":"street-car","name":"Street Car","weeklyPrice":50000},
    {"id":"sakura-bloom","name":"Sakura Bloom","weeklyPrice":50000},
    {"id":"music-beat","name":"Music Beat","weeklyPrice":50000},
    {"id":"chai-time","name":"Chai Time","weeklyPrice":50000},
    {"id":"deep-space","name":"Deep Space","weeklyPrice":50000},
    {"id":"butterfly-garden","name":"Butterfly Garden","weeklyPrice":50000},
    {"id":"bunny-hop","name":"Bunny Hop","weeklyPrice":50000}
];



const SERVER_GIFTS = [
    { id: 'g1', name: 'Balloons', price: 100 },
    { id: 'g2', name: 'Iced Lemon Cocktail', price: 300, type: 'svga' },
    { id: 'g3', name: 'Smooch', price: 1000 },
    { id: 'g4', name: 'Luxury Car', price: 9999, type: 'svga' },
    { id: 'g5', name: 'Balloon', price: 50 },
    { id: 'g6', name: 'Magic Pill', price: 90 },
    { id: 'g7', name: 'Sports Car', price: 10000 },
    { id: 'g8', name: 'Red Car', price: 1200 },
    { id: 'g9', name: 'Kiss', price: 250 },
    { id: 'g10', name: 'Fireworks', price: 2000 },
    { id: 'g11', name: 'Rose', price: 80 },
    { id: 'g12', name: 'Ice Cream', price: 50 },
    { id: 'g13', name: 'Welcome', price: 49999 },
    { id: 'g_egg', name: 'Egg', price: 10, type: 'egg' },
    { id: 'g_flower', name: 'Flower', price: 5, type: 'flower' },
    { id: 'g14', name: 'Books', price: 100 },
    { id: 'g15', name: 'Bun', price: 50 },
    { id: 'g16', name: 'Bunny', price: 150 },
    { id: 'g17', name: 'Camera', price: 200 },
    { id: 'g18', name: 'Coffee Kitty', price: 120 },
    { id: 'g19', name: 'Cute', price: 300 },
    { id: 'g20', name: 'Cute Dance', price: 500 },
    { id: 'g21', name: 'Daisy', price: 100 },
    { id: 'g22', name: 'Headphones', price: 150 },
    { id: 'g23', name: 'Lemon Juice', price: 80 },
    { id: 'g24', name: 'Let\'s Travel', price: 400 },
    { id: 'g25', name: 'Lip Product', price: 100 },
    { id: 'g26', name: 'Lipstick', price: 150 },
    { id: 'g27', name: 'Gold Money Printer', price: 1000, type: 'svga' },
    { id: 'g28', name: 'Pancake', price: 60 },
    { id: 'g29', name: 'Pokie', price: 100 },
    { id: 'g30', name: 'Samosa', price: 20 },
    { id: 'g31', name: 'Suitcase', price: 300 },
    { id: 'g32', name: 'Swag', price: 500 },
    { id: 'g33', name: 'Working', price: 100 },
    { id: 'g34', name: 'Yeda Hai Kya', price: 50 },
    { id: 'g35', name: 'Max Aura', price: 77000 },
    { id: 'g36', name: 'I M Boss', price: 101000 },
    { id: 'g37', name: 'Champagne', price: 167000 },
    { id: 'g38', name: 'Castle', price: 267000 },
    { id: 'g39', name: 'Royal Palace', price: 500000 },
    { id: 'g40', name: 'Lion King', price: 300000 },
    { id: 'g41', name: 'PK Gift', price: 10000 },
    { id: 'g42', name: 'Money Plane', price: 1000000 },
    { id: 'g43', name: 'Royal Perfume', price: 1200000 },
    { id: 'g44', name: 'Party Time', price: 400000 },
    { id: 'g45', name: 'Indian Flag', price: 1500, type: 'svga' },
    { id: 'g46', name: 'Pink Bouquet', price: 2500, type: 'svga' },
    { id: 'g47', name: 'Golden Rose', price: 5000, type: 'svga' },
    { id: 'g48', name: 'Emerald Jewelry', price: 15000, type: 'svga' },
    { id: "price-and-princes", name: "Price and Princes", price: 89999, type: 'video' },
    { id: "cosmic-together", name: "Cosmic Together", price: 299999, type: 'video' },
    { id: "lt-surprise-box", name: "Pixel Heart", price: 200, type: 'video' },
    { id: "eternal-light", name: "Space Station", price: 500, type: 'video' },
    { id: "sakura-sumrai", name: "Sakura Sumrai", price: 299999, type: 'video' },
    { id: "sky-lantern", name: "Sky Lantern", price: 999, type: 'video' },
    { id: "namaste", name: "Kiss", price: 19999, type: 'video' },
    { id: "little-monk", name: "Firework", price: 2499, type: 'video' },
    { id: "ashram", name: "Divya Astra", price: 39999, type: 'video' },
    { id: "peace-crane", name: "Kame Hame ha", price: 19999, type: 'video' },
    { id: "sakura", name: "Time Freez", price: 39999, type: 'video' },
    { id: "sakura-kiss", name: "Sakura Kiss", price: 19999, type: 'video' },
    { id: "gandu", name: "Chairman", price: 9999, type: 'video' },
    { id: "mkb-aag", name: "Snap fire", price: 45000, type: 'video' },
    { id: "snow-dance", name: "Snow Dance", price: 19999, type: 'video' },
    { id: "meteor-shower", name: "Meteor Shower", price: 999, type: 'video' },
    { id: "salsa-murt359w", name: "Salsa", price: 14999, type: 'video' },
    { id: "vampire-queen", name: "Vampire Queen", price: 39999, type: 'video' },
    { id: "propose-murt7tov", name: "Propose", price: 22000, type: 'video' },
    { id: "magic-in-rain-musbyndo", name: "Magic in Rain", price: 19999, type: 'video' },
    { id: "magical-girl-mut9drfe", name: "Magical Girl", price: 39999, type: 'video' },
    { id: "lt-mithai", name: "Sword", price: 200, type: 'video' },
    { id: "couple-dance-mut9dytj", name: "Couple Dance", price: 59999, type: 'video' },
    { id: "kitsune-blessing", name: "Kitsune Blessing", price: 19999, type: 'video' },
    { id: "lt-diya", name: "Rose", price: 200, type: 'video' },
    { id: "lt-bouquet", name: "Fairy Jar", price: 250, type: 'video' },
    { id: "doomsday-clock", name: "Doomsday Clock", price: 5999, type: 'video' },
    { id: "lt-teddy", name: "Skull", price: 300, type: 'video' },
    { id: "celestial-empress", name: "Celestial Empress", price: 12999, type: 'video' },
    { id: "lt-love-letter", name: "Magic Potion", price: 250, type: 'video' },
    { id: "shadow-throne", name: "Shadow Throne", price: 129999, type: 'video' },
    { id: "lt-rose", name: "Desi Chai", price: 300, type: 'video' },
    { id: "ocean-aura-jellyfish", name: "Ocean Aura Jellyfish", price: 1200, type: 'video' },
    { id: "bubble-heart", name: "Bubble Heart", price: 520, type: 'video' },
    { id: "celestial-wings", name: "Celestial Wings", price: 4999, type: 'video' },
    { id: "prince-princess", name: "Prince & Princess", price: 29999, type: 'video' },
    { id: "make-a-wish", name: "Make a wish", price: 130000, type: 'video' },
    { id: "rose-place", name: "ROSE PLACE", price: 39999, type: 'video' },
    { id: "billy-butcher", name: "Billy Butcher", price: 129999, type: 'video' },
    { id: "infinite-fall", name: "Infinite Fall", price: 39999, type: 'video' },
    { id: "midnight-moonkiss", name: "Midnight MoonKiss", price: 12999, type: 'video' },
    { id: "flower-fairy", name: "Flower fairy", price: 20000, type: 'video' },
    { id: "crimson-kiss", name: "Crimson Kiss 💋", price: 24999, type: 'video' },
    { id: "snowelle", name: "Snowelle🎀🍂", price: 15000, type: 'video' },
    { id: "paradise", name: "Paradise", price: 54999, type: 'video' },
    { id: "ghat-blessings", name: "Ghat blessings", price: 40000, type: 'video' },
    { id: "unspoken-love", name: "Unspoken love", price: 2500, type: 'video' },
    { id: "half-moon", name: "HALF MOON", price: 20000, type: 'video' },
    { id: "eiffel-romance", name: "Eiffel romance", price: 19999, type: 'video' },
    { id: "midnight-pursuit-mvf301y6", name: "Midnight Pursuit", price: 15000, type: 'video' },
    { id: "core", name: "Core", price: 1499, type: 'video' },
    { id: "birthday-cake", name: "Birthday cake", price: 1000, type: 'video' },
    { id: "royal-ghoomar", name: "Royal Ghoomar", price: 25000, type: 'video' },
    { id: "mystery-egg", name: "Mystery egg", price: 500, type: 'video' },
    { id: "hourglass", name: "Hourglass", price: 500, type: 'video' },
    { id: "ride-with-my-love", name: "Ride With My Love", price: 25000, type: 'video' },
    { id: "chocolate", name: "Chocolate", price: 500, type: 'video' },
    { id: "inferno-lion", name: "Inferno Lion", price: 7000, type: 'video' },
    { id: "cyber-hacker-mvvf1w4p", name: "Cyber Hacker", price: 25000, type: 'video' },
    { id: "king-mvwb0v1s", name: "👑KING 👑", price: 35000, type: 'video' },
    { id: "greeting", name: "GREETING", price: 1500, type: 'video' },
    { id: "rose-mw1u5ev7", name: "Rose", price: 10000, type: 'video' },
    { id: "the-rise-of-the-king", name: "THE RISE OF THE KING", price: 25000, type: 'video' },
    { id: "bomb", name: "Bomb 💣", price: 10000, type: 'video' },
    { id: "dance-with-me", name: "Dance with me", price: 8000, type: 'video' },
    { id: "caty-cats", name: "Caty cats", price: 2000, type: 'video' },
    { id: "tokyo-drift", name: "Tokyo drift", price: 14000, type: 'video' },
    { id: "propose", name: "Shadow Dragon", price: 70000, type: 'video' },
    { id: "mojito", name: "Shikanji", price: 1200, type: 'video' },
    { id: "dancer-mouse", name: "Dancer mouse", price: 500, type: 'video' },
    { id: "shooting-star", name: "Shooting star", price: 14500, type: 'video' },
    { id: "laughing-cat", name: "Laughing cat", price: 500, type: 'video' },
    { id: "david-putr-mwh9fypp", name: "David putr💀", price: 25000, type: 'video' },
    { id: "royal-proposal-mx0okrcp", name: "Royal Proposal", price: 9000, type: 'video' },
    { id: "golden-car-mx0oks65", name: "GOLDEN CAR", price: 1500, type: 'video' },
    { id: "skull-king-mx0oks7n", name: "SKULL KING", price: 1000, type: 'video' },
    { id: "titan-awakening-mx0vpmm7", name: "Titan Awakening", price: 41000, type: 'video' }
];

const voicePresence = new Map(); 

function getRoomLevel(exp) {
    if (exp >= 14000000000) return 30;
    if (exp >= 11500000000) return 29;
    if (exp >= 9500000000) return 28;
    if (exp >= 7800000000) return 27;
    if (exp >= 6400000000) return 26;
    if (exp >= 5200000000) return 25;
    if (exp >= 4200000000) return 24;
    if (exp >= 3400000000) return 23;
    if (exp >= 2700000000) return 22;
    if (exp >= 2100000000) return 21;
    if (exp >= 1600000000) return 20;
    if (exp >= 1200000000) return 19;
    if (exp >= 900000000) return 18;
    if (exp >= 650000000) return 17;
    if (exp >= 450000000) return 16;
    if (exp >= 300000000) return 15;
    if (exp >= 200000000) return 14;
    if (exp >= 130000000) return 13;
    if (exp >= 80000000) return 12;
    if (exp >= 45000000) return 11;
    if (exp >= 24000000) return 10;
    if (exp >= 11000000) return 9;
    if (exp >= 4800000) return 8;
    if (exp >= 2000000) return 7;
    if (exp >= 800000) return 6;
    if (exp >= 300000) return 5;
    if (exp >= 100000) return 4;
    if (exp >= 30000) return 3;
    if (exp >= 8000) return 2;
    return 1;
}

function getVipLevel(growthPts) {
    if (growthPts >= 6800000) return 11;
    if (growthPts >= 3380000) return 10;
    if (growthPts >= 1680000) return 9;
    if (growthPts >= 820000) return 8;
    if (growthPts >= 380000) return 7;
    if (growthPts >= 140000) return 6;
    if (growthPts >= 60000) return 5;
    if (growthPts >= 25000) return 4;
    if (growthPts >= 5000) return 3;
    if (growthPts >= 1000) return 2;
    return 1;
}

async function processTimeExp(roomId, minutesToProcess, db, admin) {
    if (minutesToProcess <= 0) return;
    try {
        const roomRef = db.collection('voiceSessions').doc(roomId);
        const todayStr = new Date().toISOString().split('T')[0];

        await db.runTransaction(async (t) => {
            const doc = await t.get(roomRef);
            if (!doc.exists) return;
            const data = doc.data();

            let currentDailyTimeExp = data.dailyDate === todayStr ? (data.dailyTimeExp || 0) : 0;
            let currentDailyExp = data.dailyDate === todayStr ? (data.dailyExp || 0) : 0;
            let currentTotalExp = data.exp || 0;

            let expToAdd = minutesToProcess;
            
            if (currentDailyTimeExp + expToAdd > 5000) {
                expToAdd = 5000 - currentDailyTimeExp;
            }

            if (expToAdd <= 0) {
                if (data.dailyDate !== todayStr) t.update(roomRef, { dailyDate: todayStr, dailyTimeExp: 0, dailyExp: 0 });
                return;
            }

            const newTotalExp = currentTotalExp + expToAdd;
            const newLevel = getRoomLevel(newTotalExp);

            t.update(roomRef, {
                exp: newTotalExp,
                level: newLevel,
                dailyExp: currentDailyExp + expToAdd,
                dailyTimeExp: currentDailyTimeExp + expToAdd,
                dailyDate: todayStr
            });
        });
    } catch (e) {
        console.error("Failed to process room time exp:", e);
    }
}

cron.schedule('0 * * * *', async () => {
    console.log('⏳ Flushing Hourly Voice Room Time EXP...');
    const now = Date.now();
    for (const [socketId, data] of voicePresence.entries()) {
        const minutes = Math.floor((now - data.joinTime) / 60000);
        if (minutes > 0) {
            await processTimeExp(data.roomId, minutes, db, admin);
            data.joinTime = now; 
        }
    }
});

const app = express();
for (const assetDir of ['gift', 'frame', 'emogis', 'ring']) {
    app.use(`/${assetDir}`, (req, res, next) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', '*');
        if (req.method === 'OPTIONS') return res.sendStatus(200);
        next();
    }, express.static(`public/${assetDir}`));
}
const ALLOWED_ORIGINS = ['https://who-is-spy-backend.duckdns.org', 'https://whoisspy-voice.duckdns.org', 'capacitor://localhost', 'http://localhost', 'https://localhost', 'http://localhost:3000', 'https://localhost:3000', 'http://localhost:3001'];
app.use(cors({
    origin: (origin, callback) => {
        // Return exact origin string when present so CORS allows credentials without blocking mobile/Capacitor webviews
        callback(null, origin || true);
    },
    credentials: true
}));
app.use(express.json());

const SUB_ADMIN_PASSWORD = '7076';

app.post('/api/subadmin/verify-dating', async (req, res) => {
    const { subadminPassword, uid, action } = req.body;
    
    if (subadminPassword !== SUB_ADMIN_PASSWORD) {
        return res.status(401).json({ error: 'Invalid sub-admin password' });
    }
    if (!uid || !action || !['approve', 'reject'].includes(action)) {
        return res.status(400).json({ error: 'Invalid parameters' });
    }

    try {
        const newStatus = action === 'approve' ? 'approved' : 'rejected';
        await db.collection('userProfiles').doc(uid).update({
            datingVerificationStatus: newStatus,
            datingVerificationReviewedAt: Date.now()
        });
        res.json({ success: true, message: `Verification ${newStatus} successfully` });
    } catch (e) {
        console.error('Error verifying dating profile:', e);
        res.status(500).json({ error: 'Server error updating verification' });
    }
});
app.use('/api/dating', datingRouter);

// --- SECURE DELETE ACCOUNT API (7-Day Grace Period) ---
app.post('/api/delete-account', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        const GRACE_PERIOD_DAYS = 7;
        const now = Date.now();
        const deletionScheduledAt = now + (GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000);

        // Schedule deletion - do NOT delete Firebase Auth user or erase contact fields yet!
        // This ensures the player cannot create a new account during the 7 days.
        await db.collection('userProfiles').doc(uid).update({
            isPendingDeletion: true,
            deletionRequestedAt: now,
            deletionScheduledAt: deletionScheduledAt
        });

        res.json({ 
            success: true, 
            message: `Account scheduled for permanent deletion in ${GRACE_PERIOD_DAYS} days.`,
            deletionScheduledAt 
        });
    } catch (error) {
        console.error('[Delete Account API] Error:', error.message);
        res.status(500).json({ error: 'Failed to schedule account deletion' });
    }
});

// --- CANCEL ACCOUNT DELETION API (Restore Account) ---
app.post('/api/cancel-delete-account', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        await db.collection('userProfiles').doc(uid).update({
            isPendingDeletion: false,
            isDeleted: false,
            deletionRequestedAt: admin.firestore.FieldValue.delete(),
            deletionScheduledAt: admin.firestore.FieldValue.delete()
        });

        res.json({ success: true, message: 'Account deletion cancelled and restored successfully' });
    } catch (error) {
        console.error('[Cancel Delete Account API] Error:', error.message);
        res.status(500).json({ error: 'Failed to restore account' });
    }
});

// --- SYNC LINKED AUTH PROVIDERS API (LINK-ONLY ACCOUNT UNIFICATION) ---
app.post('/api/account/sync-linked-providers', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        const profileRef = db.collection('userProfiles').doc(uid);
        const [userRecord, profileSnap] = await Promise.all([
            admin.auth().getUser(uid),
            profileRef.get()
        ]);

        if (!profileSnap.exists) {
            return res.status(404).json({ error: 'User profile not found' });
        }

        const providerData = Array.isArray(userRecord.providerData) ? userRecord.providerData : [];
        const linkedProviders = Array.from(new Set(
            providerData.map((p) => p && p.providerId).filter(Boolean)
        ));

        const googleProvider = providerData.find((p) => p && p.providerId === 'google.com');
        const appleProvider = providerData.find((p) => p && p.providerId === 'apple.com');
        const phoneProvider = providerData.find((p) => p && p.providerId === 'phone');

        const resolvedEmail = (googleProvider && googleProvider.email) || userRecord.email || (appleProvider && appleProvider.email) || null;
        const resolvedPhone = (phoneProvider && phoneProvider.phoneNumber) || userRecord.phoneNumber || null;

        const updates = {
            linkedProviders
        };
        if (resolvedEmail) {
            updates.gmailId = resolvedEmail;
            updates.email = resolvedEmail;
        }
        if (resolvedPhone) {
            updates.mobileNumber = resolvedPhone;
        }

        await profileRef.update(updates);

        const existingData = profileSnap.data() || {};
        res.json({
            success: true,
            linkedProviders,
            gmailId: resolvedEmail || existingData.gmailId || null,
            mobileNumber: resolvedPhone || existingData.mobileNumber || null
        });
    } catch (error) {
        console.error('[Sync Linked Providers API] Error:', error.message);
        res.status(500).json({ error: 'Failed to sync linked providers' });
    }
});

// --- PRE-CHECK PHONE AVAILABILITY BEFORE SENDING LINKING OTP ---
const phoneCheckRateLimitMap = new Map();

app.post('/api/account/check-phone-availability', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    // Per-UID rate limit: max 20 availability checks per 5 minutes to prevent scraping
    const now = Date.now();
    const WINDOW_MS = 5 * 60 * 1000;
    const MAX_CHECKS = 20;
    const rateEntry = phoneCheckRateLimitMap.get(uid);
    if (rateEntry && now - rateEntry.windowStart < WINDOW_MS) {
        if (rateEntry.count >= MAX_CHECKS) {
            return res.status(429).json({
                error: 'Too many phone checks. Please wait a few minutes before checking another number.'
            });
        }
        rateEntry.count += 1;
    } else {
        phoneCheckRateLimitMap.set(uid, { windowStart: now, count: 1 });
        setTimeout(() => {
            const current = phoneCheckRateLimitMap.get(uid);
            if (current && Date.now() - current.windowStart >= WINDOW_MS) {
                phoneCheckRateLimitMap.delete(uid);
            }
        }, WINDOW_MS + 1000);
    }

    const rawPhone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
    if (!rawPhone.startsWith('+')) {
        return res.status(400).json({ error: 'Mobile number must include country code (e.g. +91).' });
    }

    const digits = rawPhone.replace(/\D/g, '');
    const formattedPhone = `+${digits}`;
    if (!/^\+[1-9]\d{9,14}$/.test(formattedPhone)) {
        return res.status(400).json({ error: 'Please enter a valid mobile number with country code.' });
    }

    try {
        const callerRecord = await admin.auth().getUser(uid);
        const callerHasPhone = Array.isArray(callerRecord.providerData)
            ? callerRecord.providerData.some((p) => p && p.providerId === 'phone')
            : false;

        if (callerHasPhone) {
            return res.json({
                success: true,
                available: false,
                alreadyLinkedToSelf: true,
                phoneNumber: formattedPhone,
                message: 'A mobile number is already linked to this account and cannot be unlinked or changed.'
            });
        }

        let existingAuthUser = null;
        try {
            existingAuthUser = await admin.auth().getUserByPhoneNumber(formattedPhone);
        } catch (authErr) {
            const errCode = authErr?.code || authErr?.errorInfo?.code;
            if (errCode !== 'auth/user-not-found') {
                throw authErr;
            }
        }

        if (existingAuthUser) {
            if (existingAuthUser.uid === uid) {
                return res.json({
                    success: true,
                    available: false,
                    alreadyLinkedToSelf: true,
                    phoneNumber: formattedPhone,
                    message: 'This mobile number is already linked to your account.'
                });
            }
            return res.json({
                success: true,
                available: false,
                alreadyInUse: true,
                phoneNumber: formattedPhone,
                message: 'This mobile number is already linked with another account. Please enter an unused mobile number.'
            });
        }

        // Secondary Firestore check (covers 7-day pending deletion profiles or legacy records)
        const existingProfilesSnap = await db.collection('userProfiles')
            .where('mobileNumber', '==', formattedPhone)
            .limit(5)
            .get();

        const takenInProfiles = existingProfilesSnap.docs.some((profileDoc) => {
            if (profileDoc.id === uid) return false;
            const data = profileDoc.data() || {};
            return data.isDeleted !== true;
        });

        if (takenInProfiles) {
            return res.json({
                success: true,
                available: false,
                alreadyInUse: true,
                phoneNumber: formattedPhone,
                message: 'This mobile number is already linked with another account. Please enter an unused mobile number.'
            });
        }

        return res.json({
            success: true,
            available: true,
            alreadyInUse: false,
            phoneNumber: formattedPhone,
            message: 'Mobile number is available.'
        });
    } catch (error) {
        console.error('[Check Phone Availability API] Error:', error.message);
        return res.status(500).json({ error: 'Unable to verify mobile number right now. Please try again.' });
    }
});
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
        callback(null, origin || true);
    },
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
    credentials: true
  },
  allowEIO3: true,
  transports: ['websocket', 'polling']
});

setupLudoRoutes(app, db, io, admin);
setupJakaroRoutes(app, db, io, admin);
setupCoinSellerRoutes(app, db, admin);

const { setupFamilyRoutes } = require('./familyHandler');
setupFamilyRoutes(app, db, admin);

const { setupFriendRoutes } = require('./friendsHandler');
setupFriendRoutes(app, db, admin);

async function verifyUserAllowedInRoom(roomName, uid, dbInstance) {
    if (!roomName || !uid) return false;
    try {
        const collectionName = roomName.startsWith('VR') ? 'voiceSessions' : 'gameSessions';
        const roomDoc = await dbInstance.collection(collectionName).doc(roomName).get();
        if (!roomDoc.exists) return true; 
        const data = roomDoc.data();
        if (collectionName === 'voiceSessions' && data.status !== 'deleted') {
            if (data.isLocked) {
                const playerIds = data.playerUserIds || [];
                const seatedIds = data.seatedPlayerUserIds || [];
                const visitedIds = data.visitedUserIds || [];
                const adminIds = data.adminUserIds || [];
                const hostId = data.hostUserId;
                if (hostId === uid || adminIds.includes(uid) || playerIds.includes(uid) || seatedIds.includes(uid) || visitedIds.includes(uid)) {
                    return true;
                }
                return false; // Deny access to locked rooms until socket validates password
            }
            return true; // Allow participants and visitors into active public voice rooms immediately
        }
        if (collectionName === 'gameSessions' && !data.password && data.status !== 'deleted') {
            return true; // Allow players and spectators into public game rooms immediately
        }
        const playerIds = data.playerUserIds || [];
        const seatedIds = data.seatedPlayerUserIds || [];
        const visitedIds = data.visitedUserIds || [];
        const hostId = data.hostUserId;
        return (hostId === uid || playerIds.includes(uid) || seatedIds.includes(uid) || visitedIds.includes(uid));
    } catch (e) {
        console.error("Room membership check error:", e);
        return true; 
    }
}

app.get('/api/proxy-audio', async (req, res) => {
    const url = req.query.url;
    if (!url) return res.status(400).send("Missing url parameter");
    try {
        const https = require('https');
        https.get(url, (proxyRes) => {
            if (proxyRes.statusCode !== 200) {
                return res.status(proxyRes.statusCode).send("Failed to fetch from origin");
            }
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Content-Type", proxyRes.headers["content-type"] || "audio/mpeg");
            res.setHeader("Cache-Control", "public, max-age=86400");
            proxyRes.pipe(res);
        }).on('error', (e) => {
            res.status(500).send("Proxy error: " + e.message);
        });
    } catch (e) {
        res.status(500).send("Proxy fetch error: " + e.message);
    }
});
app.post('/api/livekit-token', async (req, res) => {
    const roomName = req.body.channelName || req.body.roomName;
    const participantId = req.body.uid || req.body.participantName;

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;

    if (!roomName || !participantId) return res.status(400).json({ error: 'Missing parameters' });
    if (!apiKey || !apiSecret) return res.status(500).json({ error: 'LiveKit keys missing on server' });

    // 🛑 STRICT SECURITY: Firebase Auth token is MANDATORY to prevent unauthorized voice room access
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Authentication required' });
    }
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        if (decoded.uid !== participantId && decoded.uid !== String(participantId)) {
            return res.status(403).json({ error: 'Forbidden: UID mismatch' });
        }
    } catch (e) {
        console.warn('[LiveKit Token] Invalid auth token:', e.message);
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        let isAllowed = true;
        let initialMetadata = { seat: null, username: "User", photoURL: null };

        let collectionName = 'gameSessions';
        if (roomName.startsWith('VR')) {
            collectionName = 'voiceSessions';
        } else if (roomName.startsWith('LD')) {
            collectionName = 'ludoSessions';
        }
        
        // ⚡ ULTRA-FAST TOKEN GENERATION: Try RAM first, skip userProfile read entirely!
        let roomData = null;
        if (collectionName === 'voiceSessions') {
            // Always fetch fresh lock/password metadata from Firestore so updates from any client version take effect immediately
            try {
                const roomDoc = await db.collection('voiceSessions').doc(roomName).get();
                if (roomDoc.exists) {
                    roomData = roomDoc.data();
                    if (activeRoomRAM.has(roomName)) {
                        const ramRoom = activeRoomRAM.get(roomName);
                        ramRoom.isLocked = !!roomData.isLocked;
                        ramRoom.password = roomData.password || null;
                    }
                }
            } catch (e) {
                console.warn("[LiveKit Token] Firestore read fallback warning:", e.message);
            }
            if (!roomData && activeRoomRAM.has(roomName)) {
                roomData = activeRoomRAM.get(roomName);
            }
        } else if (activeRoomRAM.has(roomName)) {
            roomData = activeRoomRAM.get(roomName);
        } else {
            // Fallback to Firestore if not in RAM (e.g. game rooms or unloaded voice rooms)
            const roomDoc = await db.collection(collectionName).doc(roomName).get();
            if (roomDoc.exists) roomData = roomDoc.data();
        }

        if (roomData) {
            const uid = String(participantId);
            if (collectionName === 'voiceSessions' && roomData.status !== 'deleted') {
                if (roomData.isLocked) {
                    const adminIds = roomData.adminUserIds || [];
                    const hostId = roomData.hostUserId;
                    const reqPassword = req.body.password;
                    const isInvite = req.body.isInvite === true || req.body.isInvite === 'true';

                    const passwordMatches = roomData.password != null && reqPassword != null && String(roomData.password).trim() === String(reqPassword).trim();

                    const ramRoom = activeRoomRAM.get(roomName);
                    const ramPlayers = ramRoom?.playerUserIds || [];
                    const ramSeated = Object.values(ramRoom?.players || {}).filter(p => p && p.id).map(p => String(p.id));
                    const docPlayers = roomData.playerUserIds || [];
                    const docSeated = roomData.seatedPlayerUserIds || [];
                    const isAlreadyInRoom = ramPlayers.includes(uid) || ramSeated.includes(uid) || docPlayers.includes(uid) || docSeated.includes(uid);

                    if (hostId === uid || adminIds.includes(uid) || isInvite || passwordMatches || isAlreadyInRoom) {
                        isAllowed = true;
                    } else {
                        isAllowed = false;
                    }
                }
            } else if ((collectionName === 'gameSessions' || collectionName === 'ludoSessions') && !roomData.password && roomData.status !== 'deleted') {
                isAllowed = true;
            } else {
                const playerIds = roomData.playerUserIds || [];
                const seatedIds = roomData.seatedPlayerUserIds || [];
                const visitedIds = roomData.visitedUserIds || [];
                const hostId = roomData.hostUserId;
                isAllowed = (hostId === uid || playerIds.includes(uid) || seatedIds.includes(uid) || visitedIds.includes(uid));
            }
        }

        if (!isAllowed) {
            console.error(`[LiveKit Token] Blocked unauthorized token request for room ${roomName} by user ${participantId}`);
            return res.status(403).json({ error: 'Unauthorized to access this room channel' });
        }

        // ⚡ PERFORMANCE FIX: Always grant canPublish: true.
        const at = new AccessToken(apiKey, apiSecret, { identity: String(participantId) });
        at.addGrant({ roomJoin: true, room: roomName, canUpdateOwnMetadata: true, canPublish: true, canPublishData: true });

        // We skip the slow userProfile read. The UI doesn't rely on LiveKit metadata for rendering players.
        at.name = "User";
        at.metadata = JSON.stringify(initialMetadata);

        const token = await at.toJwt();
        res.json({ token, provider: 'livekit' });
    } catch (error) {
        console.error('[LiveKit Token] Generation failed:', error);
        res.status(500).json({ error: 'Failed to generate LiveKit token' });
    }
});

// --- SECURE BOT AUDIO PROXY (HIDES SECRET WORDS FROM CLIENTS) ---
app.get('/api/bot-audio', async (req, res) => {
    const { sessionId, gameId, botId, roundNumber, turnIndex } = req.query;
    if (!sessionId || !gameId || !botId) {
        return res.status(400).send('Missing parameters');
    }

    // 🛑 STRICT SECURITY: Require Firebase Auth to prevent unauthenticated access
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).send('Unauthorized: Authentication required');
    }
    try {
        await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
    } catch (e) {
        return res.status(401).send('Unauthorized: Invalid token');
    }

    try {
        const gameDoc = await db.collection('gameSessions').doc(String(sessionId)).collection('games').doc(String(gameId)).get();
        if (!gameDoc.exists) return res.status(404).send('Game not found');
        const gameData = gameDoc.data()?.gameData;
        if (!gameData || !gameData.villagerWord || !gameData.spyWord || !gameData.category) {
            return res.status(404).send('Game data not found');
        }

        const getCategoryShortcode = (cat) => {
            const map = { "Food": "Food", "Sports": "Sports", "City/Building": "CB", "Animals/Plants/Nature": "APL", "Life": "Life", "Character/Profession": "CP", "Other": "Other" };
            return map[cat] || "Other";
        };
        const voices = ['Aarti', 'Anjali', 'Divya', 'Kavita', 'Neha', 'Pooja', 'Riya', 'Simran', 'Sneha', 'Zara'];
        let hash = 0;
        const bId = String(botId);
        for (let i = 0; i < bId.length; i++) hash += bId.charCodeAt(i);
        const voiceName = voices[hash % voices.length];
        const catCode = getCategoryShortcode(gameData.category);
        const pairName = `${gameData.villagerWord}_${gameData.spyWord}`;
        const lineNum = ((hash * 3) + ((parseInt(roundNumber) || 1) * 7) + ((parseInt(turnIndex) || 0) * 11)) % 10 + 1;
        const encodedPair = encodeURIComponent(pairName);
        const fileName = encodeURIComponent(`${pairName}_line_${lineNum}.mp3`);
        const storageUrl = `https://firebasestorage.googleapis.com/v0/b/studio-1902582860-38699.firebasestorage.app/o/audio%2F${voiceName}%2F${catCode}%2F${encodedPair}%2F${fileName}?alt=media`;

        const audioRes = await fetch(storageUrl);
        if (!audioRes.ok) {
            return res.status(404).send('Audio file not found on storage');
        }

        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'public, max-age=31536000');
        const arrayBuffer = await audioRes.arrayBuffer();
        res.send(Buffer.from(arrayBuffer));
    } catch (error) {
        console.error('Bot audio proxy error:', error);
        res.status(500).send('Server error');
    }
});

// --- SECURE DAILY REWARD CLAIM API (SERVER-SIDE RATE LIMIT & DATABASE ADMIN WRITES) ---
app.post('/api/claim-daily-reward', async (req, res) => {
    const { rewardType } = req.body; 
    if (!rewardType || (rewardType !== 'coins' && rewardType !== 'xp' && rewardType !== 'diamonds')) {
        return res.status(400).json({ error: 'Invalid reward type requested' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        console.warn('[Daily Reward API] Auth error:', e.message);
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    const todayStr = getIstDateString();
    const claimField = rewardType === 'coins' ? 'lastDailyCoinsClaimDate' : (rewardType === 'diamonds' ? 'lastDailyDiamondsClaimTimestamp' : 'lastDailyXpClaimDate');

    try {
        const userRef = db.collection('userProfiles').doc(uid);
        let updatedValue = 0;
        let amountToGrant = 0;
        let newStreak = 0;
        const nowMs = Date.now();

        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw new Error("User profile not found");
            const data = doc.data();

            if (rewardType === 'diamonds') {
                const lastClaimTime = data.lastDailyDiamondsClaimTimestamp;
                if (lastClaimTime) {
                    const timeSinceLastClaim = nowMs - lastClaimTime;
                    if (timeSinceLastClaim < 24 * 60 * 60 * 1000) {
                        throw new Error("Already claimed within 24 hours");
                    }
                }
            } else {
                if (data[claimField] === todayStr) {
                    throw new Error("Already claimed today");
                }
            }

            if (rewardType === 'coins') {
                const lastClaimDateStr = data[claimField];
                let streak = data.loginStreak || 0;
                
                if (lastClaimDateStr) {
                    const lastDate = new Date(lastClaimDateStr + "T00:00:00Z");
                    const todayDate = new Date(todayStr + "T00:00:00Z");
                    const diffTime = todayDate.getTime() - lastDate.getTime();
                    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)); 
                    
                    if (diffDays === 1) {
                        streak += 1;
                        if (streak > 7) streak = 1; // Reset after 7 days
                    } else {
                        streak = 1; // Reset if missed a day
                    }
                } else {
                    streak = 1; // First time claim
                }

                const coinRewards = [100, 500, 1000, 1500, 2000, 2500, 4000];
                amountToGrant = coinRewards[streak - 1];
                newStreak = streak;
            } else if (rewardType === 'diamonds') {
                amountToGrant = 15; // Fixed diamonds reward
            } else {
                amountToGrant = 50; // Fixed XP reward
            }

            const currentBalance = data[rewardType] || 0;
            updatedValue = currentBalance + amountToGrant;

            const updateData = {
                [rewardType]: admin.firestore.FieldValue.increment(amountToGrant)
            };
            
            if (rewardType === 'diamonds') {
                updateData[claimField] = nowMs;
            } else {
                updateData[claimField] = todayStr;
            }
            
            if (rewardType === 'coins') {
                updateData.loginStreak = newStreak;
            }

            t.update(userRef, updateData);
        });

        res.json({ success: true, rewardType, amountGranted: amountToGrant, newValue: updatedValue, claimedDate: rewardType === 'diamonds' ? nowMs : todayStr, loginStreak: newStreak });
    } catch (error) {
        if (error.message === "Already claimed today" || error.message === "Already claimed within 24 hours") {
            return res.status(429).json({ error: error.message });
        }
        console.error('[Daily Reward API] Claim error:', error.message);
        res.status(500).json({ error: error.message || 'Failed to claim daily reward' });
    }
});

// --- SECURE DAILY GAME TASK CLAIM API (IST RESET + TRANSACTIONAL VERIFICATION) ---
app.post('/api/tasks/claim', async (req, res) => {
    const { taskId } = req.body || {};
    if (!taskId || typeof taskId !== 'string') {
        return res.status(400).json({ error: 'Invalid taskId requested' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        console.warn('[Daily Tasks API] Auth error:', e.message);
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        const result = await claimDailyGameTask(db, admin, uid, taskId);
        return res.json(result);
    } catch (error) {
        const statusCode = error.statusCode || 500;
        if (statusCode >= 500) {
            console.error('[Daily Tasks API] Claim error:', error.message);
        }
        return res.status(statusCode).json({ error: error.message || 'Failed to claim task reward' });
    }
});

// --- SECURE SHOP PURCHASE FRAME API ---
app.post('/api/shop/purchase-frame', async (req, res) => {
    const { frameId, purchaseDuration } = req.body;
    if (!frameId || (purchaseDuration !== 'weekly' && purchaseDuration !== 'monthly')) {
        return res.status(400).json({ error: 'Invalid frame purchase parameters' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        console.warn('[Shop API] Auth error:', e.message);
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    const verifiedFrame = SERVER_FRAMES.find(f => f.id === String(frameId));
    if (!verifiedFrame || verifiedFrame.weeklyPrice <= 0) {
        return res.status(400).json({ error: 'Invalid or admin-locked frame' });
    }

    const durationDays = purchaseDuration === 'weekly' ? 7 : 30;
    const price = purchaseDuration === 'weekly' ? verifiedFrame.weeklyPrice : verifiedFrame.weeklyPrice * 3;

    try {
        const userRef = db.collection('userProfiles').doc(uid);
        let updatedCoins = 0;
        let newExpiryTime = 0;

        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw new Error("User profile not found");
            const data = doc.data();

            const currentCoins = data.coins || 0;
            if (currentCoins < price) {
                throw new Error("Insufficient coins");
            }

            updatedCoins = currentCoins - price;
            const currentOwnedIds = (data.ownedFrameIds || []);
            const newOwnedFrameIds = currentOwnedIds.includes(String(frameId)) ? currentOwnedIds : [...currentOwnedIds, String(frameId)];

            const currentExpiryData = (data.ownedFramesExpiry || {});
            const now = Date.now();
            newExpiryTime = now + (durationDays * 24 * 60 * 60 * 1000);
            if (currentExpiryData[String(frameId)] && currentExpiryData[String(frameId)] > now) {
                newExpiryTime = currentExpiryData[String(frameId)] + (durationDays * 24 * 60 * 60 * 1000);
            }

            t.update(userRef, {
                coins: updatedCoins,
                ownedFrameIds: newOwnedFrameIds,
                [`ownedFramesExpiry.${String(frameId)}`]: newExpiryTime
            });
        });

        res.json({ success: true, frameId: String(frameId), coins: updatedCoins, newExpiryTime });
    } catch (error) {
        if (error.message === "Insufficient coins") {
            return res.status(400).json({ error: 'Insufficient coins' });
        }
        console.error('[Shop API] Purchase error:', error.message);
        res.status(500).json({ error: error.message || 'Failed to purchase frame' });
    }
});
const SERVER_RINGS = [
    { id: 'ring_1', price: 4444 },
    { id: 'ring_2', price: 7777 },
    { id: 'ring_3', price: 88888 },
    { id: 'ring_4', price: 111111 },
    { id: 'ring_5', price: 250000 },
    { id: 'ring_6', price: 300000 },
    { id: 'ring_7', price: 500000 },
    { id: 'ring_10', price: 275000 },
    { id: 'ring_11', price: 1000000 },
    { id: 'ring:rose', price: 5000 },
    { id: 'ring:clover', price: 25000 },
    { id: 'ring:bunny', price: 50000 },
    { id: 'ring:whale', price: 50000 },
    { id: 'ring:cat', price: 50000 },
    { id: 'ring:panda', price: 50000 },
    { id: 'ring:teddy', price: 50000 },
    { id: 'ring:moon', price: 5000 },
    { id: 'ring:dragon', price: 2000000 },
    { id: 'ring:butterfly', price: 600000 },
    { id: 'ring:planet', price: 600000 },
    { id: 'ring:blossom', price: 500000 },
    { id: 'ring:crown', price: 700000 },
    { id: 'ring:ruby', price: 700000 },
    { id: 'ring:amethyst', price: 500000 },
    { id: 'ring:phoenix', price: 800000 },
    { id: 'ring:sapphire', price: 1500000 },
    { id: 'ring:trident', price: 400000 },
    { id: 'ring:wyrm', price: 500000 },
    { id: 'ring:raven', price: 450000 },
    { id: 'ring:hourglass', price: 300000 },
    { id: 'ring:fairy', price: 350000 },
    { id: 'ring:wolf', price: 400000 },
    { id: 'ring:rosedome', price: 250000 },
    { id: 'ring:koi', price: 300000 },
    { id: 'ring:angel', price: 350000 },
    { id: 'ring:castle', price: 400000 },
    { id: 'ring:snowflake', price: 300000 },
    { id: 'ring:sakura', price: 250000 },
    { id: 'ring:galaxy', price: 450000 },
    { id: 'ring:deer', price: 250000 },
    { id: 'ring:swans', price: 350000 },
    { id: 'ring:golddragon', price: 500000 },
    { id: 'ring:angeldevil', price: 5000 },
    { id: 'ring:lavacrystal', price: 5000 },
    { id: 'ring:fireflyheart', price: 5000 },
    { id: 'ring:twinkoi', price: 5000 },
    { id: 'ring:galaxystar', price: 5000 }
];

app.post('/api/shop/purchase-ring', async (req, res) => {
    const { ringId } = req.body;
    if (!ringId) return res.status(400).json({ error: 'Invalid ring purchase parameters' });

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    const verifiedRing = SERVER_RINGS.find(r => r.id === String(ringId));
    if (!verifiedRing) return res.status(400).json({ error: 'Invalid ring' });

    const price = verifiedRing.price;

    try {
        const userRef = db.collection('userProfiles').doc(uid);
        let updatedCoins = 0;

        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw new Error("User profile not found");
            const data = doc.data();

            const currentCoins = data.coins || 0;
            if (currentCoins < price) throw new Error("Insufficient coins");

            updatedCoins = currentCoins - price;
            const currentOwnedIds = (data.ownedRings || []);
            const newOwnedRings = currentOwnedIds.includes(String(ringId)) ? currentOwnedIds : [...currentOwnedIds, String(ringId)];

            t.update(userRef, {
                coins: updatedCoins,
                ownedRings: newOwnedRings
            });
        });

        res.json({ success: true, ringId: String(ringId), coins: updatedCoins });
    } catch (error) {
        if (error.message === "Insufficient coins") return res.status(400).json({ error: 'Insufficient coins' });
        res.status(500).json({ error: error.message || 'Failed to purchase ring' });
    }
});

// --- CP PROPOSAL APIs ---
function createCpHttpError(status, message) {
    const err = new Error(message);
    err.httpStatus = status;
    return err;
}

app.post('/api/cp/send-proposal', async (req, res) => {
    const ringId = typeof req.body?.ringId === 'string' || typeof req.body?.ringId === 'number'
        ? String(req.body.ringId).trim()
        : '';
    const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

    if (!ringId || !targetUserId) {
        return res.status(400).json({ error: 'Missing parameters' });
    }
    if (!Object.prototype.hasOwnProperty.call(RING_PRICES, ringId)) {
        return res.status(400).json({ error: 'Invalid ring' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    if (targetUserId === uid) {
        return res.status(400).json({ error: 'You cannot send a ring proposal to yourself.' });
    }

    try {
        const nowMs = Date.now();
        const userRef = db.collection('userProfiles').doc(uid);
        const targetRef = db.collection('userProfiles').doc(targetUserId);
        const dmId = [uid, targetUserId].sort().join('_');
        const dmRef = db.collection('directMessages').doc(dmId);

        // Lazy-expire sender's stale pending proposal if its 24h timer already elapsed
        const preSenderDoc = await userRef.get();
        if (!preSenderDoc.exists) {
            return res.status(404).json({ error: 'User not found' });
        }
        const prePending = preSenderDoc.data()?.pendingCpProposal;
        if (prePending && prePending.proposalId) {
            const preExpiresAt = extractTimestampMillis(prePending.expiresAt);
            if (preExpiresAt && nowMs >= preExpiresAt) {
                await expireProposalByIds(db, admin, {
                    proposalId: prePending.proposalId,
                    dmId: prePending.dmId,
                    messageId: prePending.messageId,
                    nowMs,
                });
            }
        }

        let responsePayload = { success: true };

        await db.runTransaction(async (t) => {
            const [doc, targetDoc, dmDoc] = await Promise.all([
                t.get(userRef),
                t.get(targetRef),
                t.get(dmRef),
            ]);

            if (!doc.exists) throw createCpHttpError(404, "User not found");
            if (!targetDoc.exists || targetDoc.data()?.isDeleted) throw createCpHttpError(404, "Target user not found");

            const data = doc.data() || {};
            const targetData = targetDoc.data() || {};

            const myBlocked = Array.isArray(data.blockedUsers) ? data.blockedUsers : [];
            const theirBlocked = Array.isArray(targetData.blockedUsers) ? targetData.blockedUsers : [];
            if (myBlocked.includes(targetUserId) || theirBlocked.includes(uid)) {
                throw createCpHttpError(403, "Cannot send a ring to this user.");
            }

            if (data.cpPartner && data.cpPartner !== targetUserId) {
                throw createCpHttpError(400, "First take divorce");
            }

            const isAlreadyCP = data.cpPartner === targetUserId;

            if (!isAlreadyCP) {
                if (data.pendingCpProposal) {
                    throw createCpHttpError(
                        400,
                        "You already have a pending CP proposal. Wait until it is accepted, rejected, or expires after 24 hours."
                    );
                }
                if (targetData.cpPartner) {
                    throw createCpHttpError(400, "This user is already in a CP.");
                }
            }

            const currentOwnedRings = Array.isArray(data.ownedRings) ? data.ownedRings : [];
            const ringIndex = currentOwnedRings.indexOf(ringId);
            if (ringIndex === -1) {
                throw createCpHttpError(400, "You don't own this ring");
            }

            // Lock ring: remove ONLY ONE copy from sender's inventory
            const newOwnedRings = [...currentOwnedRings];
            newOwnedRings.splice(ringIndex, 1);

            if (isAlreadyCP) {
                // Already CP partners: gift the ring directly and grant aura (price / 5) to receiver only
                const targetOwnedRings = Array.isArray(targetData.ownedRings) ? targetData.ownedRings : [];
                const auraGain = calculateRingAuraGain(ringId);
                const receiverAuraUpdates = applyReceiverRingAuraWrites(t, {
                    db,
                    adminSdk: admin,
                    receiverRef: targetRef,
                    receiverData: targetData,
                    senderId: uid,
                    senderData: data,
                    ringId,
                    auraGain,
                    type: 'received_cp_ring',
                });

                t.update(userRef, { ownedRings: newOwnedRings });
                t.update(targetRef, {
                    ownedRings: [...targetOwnedRings, ringId],
                    ...receiverAuraUpdates,
                });

                const dmUpdateData = {
                    lastMessageText: '💍 Sent a CP Ring Gift',
                    lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastMessageSenderId: uid,
                    [`unreadCounts.${targetUserId}`]: admin.firestore.FieldValue.increment(1),
                };
                if (!dmDoc.exists) {
                    t.set(dmRef, {
                        ...dmUpdateData,
                        unreadCounts: { [targetUserId]: 1 },
                        participants: [uid, targetUserId],
                        participantInfo: {
                            [uid]: { username: data.username, photoURL: data.photoURL || null },
                            [targetUserId]: { username: targetData.username, photoURL: targetData.photoURL || null },
                        },
                    });
                } else {
                    t.update(dmRef, dmUpdateData);
                }

                const messageRef = dmRef.collection('messages').doc();
                t.set(messageRef, {
                    senderId: uid,
                    text: 'Sent a CP Ring Gift',
                    type: 'cp_ring_gift',
                    ringId,
                    auraGained: auraGain,
                    sentAt: admin.firestore.FieldValue.serverTimestamp(),
                    status: 'accepted',
                });

                responsePayload = { success: true, mode: 'ring_gift', auraGained: auraGain };
            } else {
                // Single active proposal with 24-hour auto-expiry timer
                const txNow = Date.now();
                const expiresAt = txNow + PROPOSAL_TTL_MS;
                const messageRef = dmRef.collection('messages').doc();
                const proposalId = messageRef.id;
                const proposalRef = db.collection('cpProposals').doc(proposalId);

                t.update(userRef, {
                    ownedRings: newOwnedRings,
                    pendingCpProposal: {
                        proposalId,
                        dmId,
                        messageId: messageRef.id,
                        senderId: uid,
                        receiverId: targetUserId,
                        receiverName: targetData.username || 'Player',
                        receiverPhoto: targetData.photoURL || null,
                        ringId,
                        createdAt: txNow,
                        expiresAt,
                    },
                });

                t.set(proposalRef, {
                    id: proposalId,
                    dmId,
                    messageId: messageRef.id,
                    senderId: uid,
                    receiverId: targetUserId,
                    ringId,
                    status: 'pending',
                    createdAt: txNow,
                    expiresAt,
                    pendingExpiresAt: expiresAt,
                    pendingReceiverId: targetUserId,
                    pendingDmId: dmId,
                });

                const dmUpdateData = {
                    lastMessageText: '💍 Sent a CP Proposal',
                    lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastMessageSenderId: uid,
                    [`unreadCounts.${targetUserId}`]: admin.firestore.FieldValue.increment(1),
                };
                if (!dmDoc.exists) {
                    t.set(dmRef, {
                        ...dmUpdateData,
                        unreadCounts: { [targetUserId]: 1 },
                        participants: [uid, targetUserId],
                        participantInfo: {
                            [uid]: { username: data.username, photoURL: data.photoURL || null },
                            [targetUserId]: { username: targetData.username, photoURL: targetData.photoURL || null },
                        },
                    });
                } else {
                    t.update(dmRef, dmUpdateData);
                }

                t.set(messageRef, {
                    senderId: uid,
                    text: 'Sent a CP Proposal',
                    type: 'cp_proposal',
                    proposalId,
                    ringId,
                    sentAt: admin.firestore.FieldValue.serverTimestamp(),
                    createdAtMs: txNow,
                    expiresAt,
                    status: 'pending',
                });

                responsePayload = { success: true, mode: 'proposal', proposalId, expiresAt };
            }
        });

        // Notify target via socket
        for (const [socketId, userInfo] of socketUserMap.entries()) {
            if (userInfo && userInfo.userId === targetUserId) {
                const targetSocket = io.sockets.sockets.get(socketId);
                if (targetSocket) targetSocket.emit("receive_message", { roomId: dmId });
            }
        }

        res.json(responsePayload);
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to send proposal' });
    }
});

app.post('/api/cp/accept-proposal', async (req, res) => {
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : '';
    const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';
    if (!messageId || !targetUserId) return res.status(400).json({ error: 'Missing parameters' });

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid; // This is the person accepting (the receiver of the proposal)
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    if (targetUserId === uid) {
        return res.status(400).json({ error: 'Invalid target user' });
    }

    const dmId = [uid, targetUserId].sort().join('_'); // targetUserId is the sender of proposal
    const dmRef = db.collection('directMessages').doc(dmId);
    const messageRef = dmRef.collection('messages').doc(messageId);
    const proposalRef = db.collection('cpProposals').doc(messageId);

    try {
        // Pre-check expiry so an already-expired proposal commits its ring return instead of aborting
        const [preMsgDoc, prePropDoc] = await Promise.all([messageRef.get(), proposalRef.get()]);
        if (preMsgDoc.exists || prePropDoc.exists) {
            const preMsgData = preMsgDoc.exists ? preMsgDoc.data() : null;
            const prePropData = prePropDoc.exists ? prePropDoc.data() : null;
            const preStatus = preMsgData?.status || prePropData?.status;
            const preExpiresAt = resolveProposalExpiresAt(preMsgData, prePropData);
            if (preStatus === 'pending' && preExpiresAt && Date.now() >= preExpiresAt) {
                await expireProposalByIds(db, admin, {
                    proposalId: messageId,
                    dmId,
                    messageId,
                    nowMs: Date.now(),
                });
                return res.status(400).json({
                    error: 'This CP proposal has expired after 24 hours. The ring has been returned to the sender.',
                    expired: true,
                });
            }
        }

        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        // Single-field queries (no custom composite index needed) to clean up competing proposals once married
        const [acceptorIncomingSnap, senderIncomingSnap] = await Promise.all([
            db.collection('cpProposals').where('pendingReceiverId', '==', uid).limit(20).get(),
            db.collection('cpProposals').where('pendingReceiverId', '==', targetUserId).limit(20).get(),
        ]);

        let acceptedAuraGain = 0;

        await db.runTransaction(async (t) => {
            const [msgDoc, proposalDoc, dmDoc, myDoc, partnerDoc] = await Promise.all([
                t.get(messageRef),
                t.get(proposalRef),
                t.get(dmRef),
                t.get(myRef),
                t.get(partnerRef),
            ]);

            if (!msgDoc.exists) throw createCpHttpError(404, "Message not found");
            const msgData = msgDoc.data() || {};
            const proposalData = proposalDoc.exists ? (proposalDoc.data() || {}) : null;

            if (msgData.type !== 'cp_proposal' || msgData.status !== 'pending') {
                throw createCpHttpError(400, "Invalid proposal state");
            }
            if (msgData.senderId !== targetUserId || msgData.senderId === uid) {
                throw createCpHttpError(403, "Only the proposal recipient can accept it.");
            }

            const txNow = Date.now();
            const expiresAt = resolveProposalExpiresAt(msgData, proposalData);
            if (expiresAt && txNow >= expiresAt) {
                throw createCpHttpError(409, "PROPOSAL_EXPIRED");
            }

            if (!myDoc.exists || !partnerDoc.exists) {
                throw createCpHttpError(404, "Player profile not found");
            }

            const myData = myDoc.data() || {};
            const partnerData = partnerDoc.data() || {};

            if (myData.cpPartner) throw createCpHttpError(400, "You are already married! First take divorce.");
            if (partnerData.cpPartner) throw createCpHttpError(400, "This user is already married to someone else!");

            // Collect competing pending proposal IDs (acceptor's outgoing proposal, plus other incoming proposals)
            const candidateIds = new Set();
            if (myData.pendingCpProposal?.proposalId && myData.pendingCpProposal.proposalId !== messageId) {
                candidateIds.add(myData.pendingCpProposal.proposalId);
            }
            acceptorIncomingSnap.forEach((docSnap) => {
                if (docSnap.id !== messageId) candidateIds.add(docSnap.id);
            });
            senderIncomingSnap.forEach((docSnap) => {
                if (docSnap.id !== messageId) candidateIds.add(docSnap.id);
            });

            // Phase 1: Read all competing proposals, DM docs, message docs, and sender docs BEFORE writes
            const competingEntries = [];
            const senderDocCache = new Map([
                [uid, { ref: myRef, doc: myDoc, data: myData }],
                [targetUserId, { ref: partnerRef, doc: partnerDoc, data: partnerData }],
            ]);

            const preReadCandidates = await Promise.all(
                Array.from(candidateIds).map(async (candId) => {
                    const cPropRef = db.collection('cpProposals').doc(candId);
                    const cPropDoc = await t.get(cPropRef);
                    const cPropData = cPropDoc.exists ? (cPropDoc.data() || {}) : null;

                    let cDmId = cPropData?.dmId || null;
                    let cMsgId = cPropData?.messageId || candId;
                    if (!cDmId && myData.pendingCpProposal?.proposalId === candId) {
                        cDmId = myData.pendingCpProposal.dmId || null;
                        cMsgId = myData.pendingCpProposal.messageId || candId;
                    }

                    const cDmRef = cDmId ? db.collection('directMessages').doc(cDmId) : null;
                    const cMsgRef = (cDmRef && cMsgId) ? cDmRef.collection('messages').doc(cMsgId) : null;
                    const [cDmDoc, cMsgDoc] = await Promise.all([
                        cDmRef ? t.get(cDmRef) : Promise.resolve(null),
                        cMsgRef ? t.get(cMsgRef) : Promise.resolve(null),
                    ]);
                    return { candId, cPropRef, cPropDoc, cPropData, cDmRef, cDmDoc, cMsgRef, cMsgDoc };
                })
            );

            const missingSenderIds = new Set();
            for (const entry of preReadCandidates) {
                const cMsgData = entry.cMsgDoc?.exists ? entry.cMsgDoc.data() : null;
                const status = cMsgData?.status || entry.cPropData?.status;
                if (status !== 'pending') continue;
                const cSenderId = entry.cPropData?.senderId || cMsgData?.senderId || null;
                if (cSenderId && !senderDocCache.has(cSenderId)) {
                    missingSenderIds.add(cSenderId);
                }
                competingEntries.push({ ...entry, cMsgData, cSenderId });
            }

            if (missingSenderIds.size > 0) {
                const missingDocs = await Promise.all(
                    Array.from(missingSenderIds).map(async (sid) => {
                        const sRef = db.collection('userProfiles').doc(sid);
                        const sDoc = await t.get(sRef);
                        return { sid, ref: sRef, doc: sDoc };
                    })
                );
                for (const item of missingDocs) {
                    senderDocCache.set(item.sid, {
                        ref: item.ref,
                        doc: item.doc,
                        data: item.doc.exists ? (item.doc.data() || {}) : null,
                    });
                }
            }

            // Phase 2: All writes
            const ringId = String(msgData.ringId);
            const auraGain = calculateRingAuraGain(ringId);
            acceptedAuraGain = auraGain;

            const refundedRingsByUser = new Map();
            const clearPendingForUser = new Set([uid, targetUserId]);

            for (const entry of competingEntries) {
                const cRingId = entry.cPropData?.ringId || entry.cMsgData?.ringId || null;
                if (entry.cSenderId && cRingId) {
                    const list = refundedRingsByUser.get(entry.cSenderId) || [];
                    list.push(String(cRingId));
                    refundedRingsByUser.set(entry.cSenderId, list);
                    if (entry.cPropData?.senderId || entry.cMsgData?.senderId) {
                        const senderCached = senderDocCache.get(entry.cSenderId);
                        if (senderCached?.data?.pendingCpProposal?.proposalId === entry.candId) {
                            clearPendingForUser.add(entry.cSenderId);
                        }
                    }
                }
                if (entry.cPropDoc?.exists) {
                    t.update(entry.cPropRef, {
                        status: 'rejected',
                        resolvedAt: txNow,
                        pendingExpiresAt: admin.firestore.FieldValue.delete(),
                        pendingReceiverId: admin.firestore.FieldValue.delete(),
                        pendingDmId: admin.firestore.FieldValue.delete(),
                    });
                }
                if (entry.cMsgDoc?.exists) {
                    t.update(entry.cMsgRef, { status: 'rejected', resolvedAt: txNow });
                }
                if (entry.cDmDoc?.exists) {
                    t.update(entry.cDmRef, {
                        lastMessageText: '💍 CP proposal cancelled (ring returned)',
                        lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                        lastMessageSenderId: 'system',
                    });
                    const cancelSysRef = entry.cDmRef.collection('messages').doc();
                    t.set(cancelSysRef, {
                        senderId: 'system',
                        text: 'Proposal was automatically cancelled because a player entered a CP. Ring has been returned.',
                        type: 'text',
                        sentAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }
            }

            // Refund competing third-party senders
            for (const [sid, ringsToReturn] of refundedRingsByUser.entries()) {
                if (sid === uid || sid === targetUserId) continue;
                const cached = senderDocCache.get(sid);
                if (!cached?.doc?.exists) continue;
                const existingOwned = Array.isArray(cached.data?.ownedRings) ? cached.data.ownedRings : [];
                const updates = { ownedRings: [...existingOwned, ...ringsToReturn] };
                if (clearPendingForUser.has(sid)) {
                    updates.pendingCpProposal = admin.firestore.FieldValue.delete();
                }
                t.update(cached.ref, updates);
            }

            t.update(messageRef, {
                status: 'accepted',
                acceptedAt: txNow,
                resolvedAt: txNow,
                auraGained: auraGain,
            });

            if (proposalDoc.exists) {
                t.update(proposalRef, {
                    status: 'accepted',
                    acceptedAt: txNow,
                    resolvedAt: txNow,
                    auraGained: auraGain,
                    pendingExpiresAt: admin.firestore.FieldValue.delete(),
                    pendingReceiverId: admin.firestore.FieldValue.delete(),
                    pendingDmId: admin.firestore.FieldValue.delete(),
                });
            }

            const myOwned = Array.isArray(myData.ownedRings) ? myData.ownedRings : [];
            const partnerOwned = Array.isArray(partnerData.ownedRings) ? partnerData.ownedRings : [];
            const myRefunds = refundedRingsByUser.get(uid) || [];
            const partnerRefunds = refundedRingsByUser.get(targetUserId) || [];

            const newMyOwned = [...myOwned, ...myRefunds, ringId];
            const newPartnerOwned = [...partnerOwned, ...partnerRefunds, ringId];

            // ONLY the ring-receiving player (uid) gains Aura (ringPrice / 5) + matching gift progression!
            const receiverAuraUpdates = applyReceiverRingAuraWrites(t, {
                db,
                adminSdk: admin,
                receiverRef: myRef,
                receiverData: myData,
                senderId: targetUserId,
                senderData: partnerData,
                ringId,
                auraGain,
                type: 'received_cp_ring',
            });

            // Create entry in couples collection
            const coupleRef = db.collection('couples').doc(dmId);
            t.set(coupleRef, {
                id: dmId,
                coupleId: dmId,
                user1Id: uid,
                user2Id: targetUserId,
                user1: {
                    id: uid,
                    username: myData.username || 'User',
                    photoURL: myData.photoURL || null,
                    activeFrameId: myData.activeFrameId || null,
                },
                user2: {
                    id: targetUserId,
                    username: partnerData.username || 'User',
                    photoURL: partnerData.photoURL || null,
                    activeFrameId: partnerData.activeFrameId || null,
                },
                username: myData.username || 'User',
                photoURL: myData.photoURL || null,
                partnerData: {
                    id: targetUserId,
                    userId: targetUserId,
                    username: partnerData.username || 'User',
                    photoURL: partnerData.photoURL || null,
                    activeFrameId: partnerData.activeFrameId || null,
                },
                cpLove: 0,
                cpBlessing: 0,
                cpLevel: 1,
                cpRingId: ringId,
                cpBackground: null,
                marriedAt: admin.firestore.FieldValue.serverTimestamp(),
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            t.update(myRef, {
                coupleId: dmId,
                cpPartner: targetUserId,
                cpLevel: 1,
                cpPoints: 0,
                marriedAt: admin.firestore.FieldValue.serverTimestamp(),
                cpLove: 0,
                cpBlessing: 0,
                cpBackground: null,
                cpRingId: ringId,
                ownedRings: newMyOwned,
                cpLetter: admin.firestore.FieldValue.delete(),
                pendingCpProposal: admin.firestore.FieldValue.delete(),
                ...receiverAuraUpdates,
            });

            // Sender does NOT gain Aura
            t.update(partnerRef, {
                coupleId: dmId,
                cpPartner: uid,
                cpLevel: 1,
                cpPoints: 0,
                marriedAt: admin.firestore.FieldValue.serverTimestamp(),
                cpLove: 0,
                cpBlessing: 0,
                cpBackground: null,
                cpRingId: ringId,
                ownedRings: newPartnerOwned,
                cpLetter: admin.firestore.FieldValue.delete(),
                pendingCpProposal: admin.firestore.FieldValue.delete(),
            });

            if (dmDoc.exists) {
                t.update(dmRef, {
                    lastMessageText: '💑 Became a CP!',
                    lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastMessageSenderId: 'system',
                    [`unreadCounts.${targetUserId}`]: admin.firestore.FieldValue.increment(1),
                });
            }

            // Add system message
            const sysMsgRef = dmRef.collection('messages').doc();
            t.set(sysMsgRef, {
                senderId: 'system',
                text: auraGain > 0
                    ? `Congratulations! You are now a CP! (${myData.username || 'Receiver'} gained +${auraGain} Aura)`
                    : 'Congratulations! You are now a CP!',
                type: 'text',
                sentAt: admin.firestore.FieldValue.serverTimestamp(),
            });
        });

        for (const [socketId, userInfo] of socketUserMap.entries()) {
            if (userInfo && (userInfo.userId === targetUserId || userInfo.userId === uid)) {
                const targetSocket = io.sockets.sockets.get(socketId);
                if (targetSocket) targetSocket.emit("receive_message", { roomId: dmId });
            }
        }

        res.json({ success: true, auraGained: acceptedAuraGain, coupleId: dmId });
    } catch (error) {
        if (error.message === 'PROPOSAL_EXPIRED') {
            try {
                await expireProposalByIds(db, admin, {
                    proposalId: messageId,
                    dmId,
                    messageId,
                    nowMs: Date.now(),
                });
            } catch (expErr) {
                console.error('[CP Accept -> Expire Fallback] Error:', expErr.message);
            }
            return res.status(400).json({
                error: 'This CP proposal has expired after 24 hours. The ring has been returned to the sender.',
                expired: true,
            });
        }
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to accept proposal' });
    }
});

app.post('/api/cp/reject-proposal', async (req, res) => {
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : '';
    const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';
    if (!messageId || !targetUserId) return res.status(400).json({ error: 'Missing parameters' });

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    if (targetUserId === uid) {
        return res.status(400).json({ error: 'Invalid target user' });
    }

    try {
        const dmId = [uid, targetUserId].sort().join('_');
        const dmRef = db.collection('directMessages').doc(dmId);
        const messageRef = dmRef.collection('messages').doc(messageId);
        const proposalRef = db.collection('cpProposals').doc(messageId);
        const partnerRef = db.collection('userProfiles').doc(targetUserId); // The one who sent it

        let finalStatus = 'rejected';

        await db.runTransaction(async (t) => {
            const [msgDoc, proposalDoc, dmDoc, partnerDoc] = await Promise.all([
                t.get(messageRef),
                t.get(proposalRef),
                t.get(dmRef),
                t.get(partnerRef),
            ]);

            if (!msgDoc.exists) throw createCpHttpError(404, "Message not found");
            const msgData = msgDoc.data() || {};
            const proposalData = proposalDoc.exists ? (proposalDoc.data() || {}) : null;

            if (msgData.type !== 'cp_proposal' || msgData.status !== 'pending') {
                throw createCpHttpError(400, "Invalid proposal state");
            }
            if (msgData.senderId !== targetUserId || msgData.senderId === uid) {
                throw createCpHttpError(403, "Only the proposal recipient can reject it.");
            }

            const txNow = Date.now();
            const expiresAt = resolveProposalExpiresAt(msgData, proposalData);
            const isExpired = Boolean(expiresAt && txNow >= expiresAt);
            finalStatus = isExpired ? 'expired' : 'rejected';

            t.update(messageRef, {
                status: finalStatus,
                resolvedAt: txNow,
                ...(isExpired ? { expiredAt: txNow } : {}),
            });

            if (proposalDoc.exists) {
                t.update(proposalRef, {
                    status: finalStatus,
                    resolvedAt: txNow,
                    pendingExpiresAt: admin.firestore.FieldValue.delete(),
                    pendingReceiverId: admin.firestore.FieldValue.delete(),
                    pendingDmId: admin.firestore.FieldValue.delete(),
                });
            }

            // Return ring to sender inventory; unlock sender; ZERO aura gained by anyone
            if (partnerDoc.exists) {
                const partnerData = partnerDoc.data() || {};
                const ownedRings = Array.isArray(partnerData.ownedRings) ? partnerData.ownedRings : [];
                const senderUpdates = { ownedRings: [...ownedRings, String(msgData.ringId)] };
                if (partnerData.pendingCpProposal?.proposalId === messageId) {
                    senderUpdates.pendingCpProposal = admin.firestore.FieldValue.delete();
                }
                t.update(partnerRef, senderUpdates);
            }

            if (dmDoc.exists) {
                t.update(dmRef, {
                    lastMessageText: isExpired
                        ? '⏰ CP proposal expired (ring returned)'
                        : '💍 CP proposal rejected (ring returned)',
                    lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastMessageSenderId: 'system',
                    [`unreadCounts.${targetUserId}`]: admin.firestore.FieldValue.increment(1),
                });
            }

            const sysMsgRef = dmRef.collection('messages').doc();
            t.set(sysMsgRef, {
                senderId: 'system',
                text: isExpired
                    ? '⏰ CP proposal expired after 24 hours. Ring has been returned to the sender.'
                    : 'Proposal was rejected. Ring has been returned.',
                type: 'text',
                sentAt: admin.firestore.FieldValue.serverTimestamp(),
            });
        });

        for (const [socketId, userInfo] of socketUserMap.entries()) {
            if (userInfo && (userInfo.userId === targetUserId || userInfo.userId === uid)) {
                const targetSocket = io.sockets.sockets.get(socketId);
                if (targetSocket) targetSocket.emit("receive_message", { roomId: dmId });
            }
        }

        res.json({ success: true, status: finalStatus });
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to reject proposal' });
    }
});

app.post('/api/cp/expire-proposal', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    const proposalId = typeof req.body?.proposalId === 'string' ? req.body.proposalId.trim() : '';
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : proposalId;
    let dmId = typeof req.body?.dmId === 'string' ? req.body.dmId.trim() : '';
    const otherUserId = typeof req.body?.otherUserId === 'string' ? req.body.otherUserId.trim() : '';

    if (!dmId && otherUserId && otherUserId !== uid) {
        dmId = [uid, otherUserId].sort().join('_');
    }

    const resolvedProposalId = proposalId || messageId;
    if (!resolvedProposalId && !dmId) {
        return res.status(400).json({ error: 'Missing proposal identifiers' });
    }

    try {
        let authorized = false;
        const dmParts = dmId ? dmId.split('_') : [];
        if (dmParts.length === 2 && dmParts.includes(uid)) {
            authorized = true;
        }
        if (!authorized && resolvedProposalId) {
            const propDoc = await db.collection('cpProposals').doc(resolvedProposalId).get();
            if (propDoc.exists) {
                const pData = propDoc.data() || {};
                if (pData.senderId === uid || pData.receiverId === uid) {
                    authorized = true;
                    if (!dmId) dmId = pData.dmId;
                }
            }
        }
        if (!authorized) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        const outcome = await expireProposalByIds(db, admin, {
            proposalId: resolvedProposalId,
            dmId,
            messageId: messageId || resolvedProposalId,
            nowMs: Date.now(),
        });

        res.json({ success: true, ...outcome });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to expire proposal' });
    }
});

const BREAKUP_COST_COINS = 10000;
const MAX_CP_LETTER_LENGTH = 240;

app.post('/api/cp/breakup', async (req, res) => {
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
        const userRef = db.collection('userProfiles').doc(uid);
        let remainingCoins = 0;

        await db.runTransaction(async (t) => {
            const userDoc = await t.get(userRef);
            if (!userDoc.exists) throw createCpHttpError(404, "User not found");
            const userData = userDoc.data() || {};

            if (!userData.cpPartner) throw createCpHttpError(400, "You do not have a partner to break up with.");

            const currentCoins = Number(userData.coins) || 0;
            if (currentCoins < BREAKUP_COST_COINS) {
                throw createCpHttpError(400, "Not sufficient coins for breakup.");
            }

            const partnerId = userData.cpPartner;
            const partnerRef = db.collection('userProfiles').doc(partnerId);
            const partnerDoc = await t.get(partnerRef);

            remainingCoins = currentCoins - BREAKUP_COST_COINS;

            const updateFields = {
                coupleId: admin.firestore.FieldValue.delete(),
                cpPartner: admin.firestore.FieldValue.delete(),
                cpLevel: admin.firestore.FieldValue.delete(),
                cpPoints: admin.firestore.FieldValue.delete(),
                marriedAt: admin.firestore.FieldValue.delete(),
                cpLove: admin.firestore.FieldValue.delete(),
                cpBlessing: admin.firestore.FieldValue.delete(),
                cpBackground: admin.firestore.FieldValue.delete(),
                cpRingId: admin.firestore.FieldValue.delete(),
                cpLetter: admin.firestore.FieldValue.delete(),
            };

            t.update(userRef, {
                ...updateFields,
                coins: remainingCoins,
            });

            if (partnerDoc.exists) {
                t.update(partnerRef, updateFields);
            }

            const dmId = [uid, partnerId].sort().join('_');

            // Delete from couples collection
            t.delete(db.collection('couples').doc(dmId));

            const dmRef = db.collection('directMessages').doc(dmId);
            const sysMsgRef = dmRef.collection('messages').doc();
            t.set(sysMsgRef, {
                senderId: 'system',
                text: `${userData.username || 'Partner'} ended the CP relationship.`,
                type: 'text',
                sentAt: admin.firestore.FieldValue.serverTimestamp()
            });
        });

        res.json({ success: true, coinsDeducted: BREAKUP_COST_COINS, coins: remainingCoins });
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to process breakup' });
    }
});

app.post('/api/cp/switch-ring', async (req, res) => {
    const { ringId } = req.body;
    if (!ringId) return res.status(400).json({ error: 'Missing ring ID' });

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
        const userRef = db.collection('userProfiles').doc(uid);
        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw createCpHttpError(404, "User not found");
            const data = doc.data();
            
            if (!data.cpPartner) throw createCpHttpError(400, "You are not in a CP");

            const partnerRef = db.collection('userProfiles').doc(data.cpPartner);
            const partnerDoc = await t.get(partnerRef);
            if (!partnerDoc.exists) throw createCpHttpError(404, "Partner not found");
            
            const myOwnedRings = data.ownedRings || [];
            const partnerOwnedRings = partnerDoc.data().ownedRings || [];
            
            if (!myOwnedRings.includes(String(ringId)) && !partnerOwnedRings.includes(String(ringId))) {
                throw createCpHttpError(400, "Neither you nor your partner own this ring.");
            }

            t.update(userRef, { cpRingId: String(ringId) });
            t.update(partnerRef, { cpRingId: String(ringId) });

            const coupleId = [uid, data.cpPartner].sort().join('_');
            const coupleRef = db.collection('couples').doc(coupleId);
            t.set(coupleRef, { cpRingId: String(ringId), updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        });

        res.json({ success: true });
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to switch ring' });
    }
});

app.post('/api/cp/update-background', async (req, res) => {
    const { imageUrl } = req.body;
    if (!imageUrl) return res.status(400).json({ error: 'Missing image URL' });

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
        const userRef = db.collection('userProfiles').doc(uid);
        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw createCpHttpError(404, "User not found");
            const data = doc.data();
            
            if (!data.cpPartner) throw createCpHttpError(400, "You are not in a CP");

            const partnerRef = db.collection('userProfiles').doc(data.cpPartner);
            t.update(userRef, { cpBackground: imageUrl });
            t.update(partnerRef, { cpBackground: imageUrl });

            const coupleId = [uid, data.cpPartner].sort().join('_');
            const coupleRef = db.collection('couples').doc(coupleId);
            t.set(coupleRef, { cpBackground: imageUrl, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        });

        res.json({ success: true });
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to update background' });
    }
});

app.post('/api/cp/update-letter', async (req, res) => {
    const rawLetter = typeof req.body?.letter === 'string' ? req.body.letter : '';
    const letter = rawLetter.trim();
    if (!letter) {
        return res.status(400).json({ error: 'Promise text cannot be empty.' });
    }
    if (letter.length > MAX_CP_LETTER_LENGTH) {
        return res.status(400).json({ error: `Promise text must be ${MAX_CP_LETTER_LENGTH} characters or less.` });
    }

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
        const userRef = db.collection('userProfiles').doc(uid);
        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw createCpHttpError(404, "User not found");
            const data = doc.data() || {};

            if (!data.cpPartner) throw createCpHttpError(400, "You are not in a CP");

            const partnerRef = db.collection('userProfiles').doc(data.cpPartner);
            const partnerDoc = await t.get(partnerRef);

            t.update(userRef, { cpLetter: letter });
            if (partnerDoc.exists) {
                t.update(partnerRef, { cpLetter: letter });
            }

            const coupleId = [uid, data.cpPartner].sort().join('_');
            const coupleRef = db.collection('couples').doc(coupleId);
            t.set(coupleRef, { cpLetter: letter, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        });

        res.json({ success: true, letter });
    } catch (error) {
        const status = error.httpStatus || 500;
        res.status(status).json({ error: error.message || 'Failed to update promise text' });
    }
});

// --- BFF APIs ---
app.post('/api/bff/send-request', async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });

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
        const userRef = db.collection('userProfiles').doc(uid);
        const targetRef = db.collection('userProfiles').doc(targetUserId);

        let dmId = [uid, targetUserId].sort().join('_');
        const dmRef = db.collection('directMessages').doc(dmId);

        await db.runTransaction(async (t) => {
            const doc = await t.get(userRef);
            if (!doc.exists) throw new Error("User not found");
            const targetDoc = await t.get(targetRef);
            if (!targetDoc.exists) throw new Error("Target user not found");

            const data = doc.data();
            const targetData = targetDoc.data();

            if (data.bffs && data.bffs.includes(targetUserId)) {
                throw new Error("Already BFFs");
            }

            const dmDoc = await t.get(dmRef);
            const dmUpdateData = {
                lastMessageText: '💖 Sent a BFF Request',
                lastMessageSentAt: admin.firestore.FieldValue.serverTimestamp(),
                lastMessageSenderId: uid,
                [`unreadCounts.${targetUserId}`]: admin.firestore.FieldValue.increment(1)
            };
            if (!dmDoc.exists) {
                t.set(dmRef, {
                    ...dmUpdateData,
                    unreadCounts: { [targetUserId]: 1 },
                    participants: [uid, targetUserId],
                    participantInfo: {
                        [uid]: { username: data.username, photoURL: data.photoURL || null },
                        [targetUserId]: { username: targetData.username, photoURL: targetData.photoURL || null }
                    }
                });
            } else {
                t.update(dmRef, dmUpdateData);
            }

            const messageRef = dmRef.collection('messages').doc();
            t.set(messageRef, {
                senderId: uid,
                text: 'Sent a BFF Request',
                type: 'bff_request',
                sentAt: admin.firestore.FieldValue.serverTimestamp(),
                status: 'pending'
            });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to send request' });
    }
});

app.post('/api/bff/accept', async (req, res) => {
    const { messageId, targetUserId } = req.body;
    if (!messageId || !targetUserId) return res.status(400).json({ error: 'Missing parameters' });

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid; // The person accepting the request
    } catch (e) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    try {
        const dmId = [uid, targetUserId].sort().join('_');
        const dmRef = db.collection('directMessages').doc(dmId);
        const messageRef = dmRef.collection('messages').doc(messageId);
        
        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        await db.runTransaction(async (t) => {
            const msgDoc = await t.get(messageRef);
            if (!msgDoc.exists) throw new Error("Message not found");
            const msgData = msgDoc.data();
            
            if (msgData.type !== 'bff_request' || msgData.status !== 'pending') {
                throw new Error("Invalid request state");
            }
            if (msgData.senderId !== targetUserId) throw new Error("Invalid sender");

            t.update(messageRef, { status: 'accepted' });
            
            t.update(myRef, { bffs: admin.firestore.FieldValue.arrayUnion(targetUserId) });
            t.update(partnerRef, { bffs: admin.firestore.FieldValue.arrayUnion(uid) });
            
            const sysMsgRef = dmRef.collection('messages').doc();
            t.set(sysMsgRef, {
                senderId: 'system',
                text: 'You are now BFFs!',
                type: 'text',
                sentAt: admin.firestore.FieldValue.serverTimestamp()
            });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to accept request' });
    }
});

app.post('/api/bff/remove', async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });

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
        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        await db.runTransaction(async (t) => {
            t.update(myRef, { bffs: admin.firestore.FieldValue.arrayRemove(targetUserId) });
            t.update(partnerRef, { bffs: admin.firestore.FieldValue.arrayRemove(uid) });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to remove BFF' });
    }
});

app.post('/api/bff/make-bestie', async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });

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
        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        await db.runTransaction(async (t) => {
            t.update(myRef, {
                bffs: admin.firestore.FieldValue.arrayRemove(targetUserId),
                confidants: admin.firestore.FieldValue.arrayRemove(targetUserId),
                besties: admin.firestore.FieldValue.arrayUnion(targetUserId)
            });
            t.update(partnerRef, {
                bffs: admin.firestore.FieldValue.arrayRemove(uid),
                confidants: admin.firestore.FieldValue.arrayRemove(uid),
                besties: admin.firestore.FieldValue.arrayUnion(uid)
            });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to make bestie' });
    }
});

app.post('/api/bff/make-confidant', async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });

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
        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        await db.runTransaction(async (t) => {
            t.update(myRef, {
                bffs: admin.firestore.FieldValue.arrayRemove(targetUserId),
                besties: admin.firestore.FieldValue.arrayRemove(targetUserId),
                confidants: admin.firestore.FieldValue.arrayUnion(targetUserId)
            });
            t.update(partnerRef, {
                bffs: admin.firestore.FieldValue.arrayRemove(uid),
                besties: admin.firestore.FieldValue.arrayRemove(uid),
                confidants: admin.firestore.FieldValue.arrayUnion(uid)
            });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to make confidant' });
    }
});

app.post('/api/bff/make-bff', async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });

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
        const myRef = db.collection('userProfiles').doc(uid);
        const partnerRef = db.collection('userProfiles').doc(targetUserId);

        await db.runTransaction(async (t) => {
            t.update(myRef, {
                besties: admin.firestore.FieldValue.arrayRemove(targetUserId),
                confidants: admin.firestore.FieldValue.arrayRemove(targetUserId),
                bffs: admin.firestore.FieldValue.arrayUnion(targetUserId)
            });
            t.update(partnerRef, {
                besties: admin.firestore.FieldValue.arrayRemove(uid),
                confidants: admin.firestore.FieldValue.arrayRemove(uid),
                bffs: admin.firestore.FieldValue.arrayUnion(uid)
            });
        });

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message || 'Failed to make bff' });
    }
});

app.post('/api/security/report-emulator', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    }

    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.split(' ')[1]);
        uid = decoded.uid;
    } catch (e) {
        console.warn('[Security API] Auth error on emulator report:', e.message);
        return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
    }

    try {
        console.warn(`🚨 [Security API] Emulator detected for user ${uid}. Executing permanent ban via Admin SDK.`);
        const userRef = db.collection('userProfiles').doc(uid);
        await userRef.update({
            isBanned: true,
            banReason: req.body.reason || "Unauthorized Hardware (Emulator/Root Detected)",
            bannedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        // Immediately drop any active Socket.IO connections for this cheater!
        for (const [socketId, userInfo] of socketUserMap.entries()) {
            if (userInfo && userInfo.userId === uid) {
                const targetSocket = io.sockets.sockets.get(socketId);
                if (targetSocket) {
                    console.log(`[Security API] Disconnecting socket ${socketId} for banned cheater ${uid}`);
                    targetSocket.disconnect(true);
                }
            }
        }

        res.json({ success: true, message: 'User permanently banned and ejected' });
    } catch (error) {
        console.error('[Security API] Failed to ban emulator user:', error.message);
        res.status(500).json({ error: 'Server error executing ban' });
    }
});

const lobbyTimers = new Map();
const socketUserMap = new Map();
const onlinePlayers = new Map();
const activeGameRoomPlayers = new Map(); // roomId -> Set of userIds
const lastEnteredGameRoomTimes = new Map(); // `${roomId}_${userId}` -> timestamp

const giftQueue = [];
let isProcessingQueue = false;

const activeRoomComboCounts = new Map(); // comboId -> { count: number, lastUpdated: number }
setInterval(() => {
    const now = Date.now();
    for (const [cId, item] of activeRoomComboCounts.entries()) {
        if (now - item.lastUpdated > 20000) {
            activeRoomComboCounts.delete(cId);
        }
    }
}, 10000);

async function processGiftQueue(ioInstance) {
    if (isProcessingQueue || giftQueue.length === 0) return;
    isProcessingQueue = true;

    while (giftQueue.length > 0) {
        const currentGift = giftQueue.shift(); 
        try {
            await processSingleGiftTransaction(currentGift, ioInstance);
        } catch (error) {
            console.error("Failed to process queued gift transaction:", error);
        }
    }

    isProcessingQueue = false; 
}

async function processSingleGiftTransaction(data, ioInstance) {
    const { senderId, targetId, roomId, price, name, baseGiftId, type, roomType } = data;
    
    const collectionName = roomType || (roomId.startsWith('VR') ? 'voiceSessions' : 'gameSessions');
    const roomRef = db.collection(collectionName).doc(roomId);
    const contribRef = roomRef.collection('contributions').doc(senderId); 
    const senderRef = db.collection("userProfiles").doc(senderId);
    const targetRef = db.collection("userProfiles").doc(targetId);

    let emittedChatId = null;
    let emittedMessageText = '';
    let outSenderName = "Someone";
    let outTargetName = "Someone";
    let outGiftName = name || "Gift";
    // Capture PK score changes to mirror into RAM after transaction commits
    let pkRamUpdate = null; // { team: 'red'|'blue', amount, targetId, auraIncrease }

    await db.runTransaction(async (t) => {
        const senderDoc = await t.get(senderRef);
        const targetDoc = await t.get(targetRef);
        
        const giftInventoryRef = targetRef.collection("receivedGifts").doc(baseGiftId);
        const senderGiftLogRef = giftInventoryRef.collection("senders").doc(senderId);
        const giftInventoryDoc = await t.get(giftInventoryRef);
        const senderGiftLogDoc = await t.get(senderGiftLogRef);
        
        let roomDoc = null;
        let contribDoc = null;
        let familyDoc = null;
        let familyRef = null;
        let senderMemberDoc = null;
        let senderMemberRef = null;
        
        if (collectionName === 'voiceSessions') {
            roomDoc = await t.get(roomRef);
            contribDoc = await t.get(contribRef); 
        } else if (collectionName === 'families') {
            familyRef = db.collection('families').doc(roomId);
            familyDoc = await t.get(familyRef);
            senderMemberRef = familyRef.collection('members').doc(senderId);
            senderMemberDoc = await t.get(senderMemberRef);
        }

        if (!senderDoc.exists || !targetDoc.exists) return;
        outSenderName = senderDoc.data().username || "Someone";
        outTargetName = targetDoc.data().username || "Someone";
        const currentCoins = senderDoc.data().coins || 0;
        const senderData = senderDoc.data();
        
        const isPackageGift = data.isPackageGift === true;
        const requiredPackageQuantity = data.comboCount || 1;
        const currentPackageQuantity = (senderData.packageGifts && senderData.packageGifts[baseGiftId]) || 0;
        
        let isValidTransaction = false;
        let senderUpdates = {};
        
        if (isPackageGift) {
            isValidTransaction = currentPackageQuantity >= requiredPackageQuantity;
            if (isValidTransaction) {
                senderUpdates[`packageGifts.${baseGiftId}`] = admin.firestore.FieldValue.increment(-requiredPackageQuantity);
            }
        } else {
            isValidTransaction = currentCoins >= price;
            if (isValidTransaction) {
                senderUpdates.coins = admin.firestore.FieldValue.increment(-price);
            }
        }
        
        if (isValidTransaction) {
            const auraIncrease = Math.max(1, Math.floor(price / 5));
            const coinsReceived = Math.floor(Math.random() * price) + 1; 

            const xpIncrease = auraIncrease * 20;
            const newXp = (targetDoc.data().xp || 0) + xpIncrease;
            const newLevel = Math.floor(Math.sqrt(newXp / 100)) + 1;

            if (!isPackageGift && senderData.isVip) {
                const growthPtsToAdd = Math.floor(price / 100);
                if (growthPtsToAdd > 0) {
                    const currentPts = senderData.vipGrowthPts || 0;
                    const newPts = currentPts + growthPtsToAdd;
                    const newVipLvl = getVipLevel(newPts);

                    senderUpdates.vipGrowthPts = admin.firestore.FieldValue.increment(growthPtsToAdd);
                    senderUpdates.vipGrowthToday = admin.firestore.FieldValue.increment(growthPtsToAdd);
                    
                    if (newVipLvl !== (senderData.vipLevel || 1)) {
                        senderUpdates.vipLevel = newVipLvl;
                        
                        let periodDays = 30; 
                        if (newVipLvl >= 11) periodDays = 120;
                        else if (newVipLvl >= 9) periodDays = 90;
                        else if (newVipLvl >= 7) periodDays = 75;
                        else if (newVipLvl >= 4) periodDays = 60;
                        else if (newVipLvl === 1) periodDays = 0; 
                        
                        const nextDate = new Date();
                        nextDate.setDate(nextDate.getDate() + periodDays);
                        
                        senderUpdates.relegationPeriodEnd = admin.firestore.Timestamp.fromDate(nextDate);
                        senderUpdates.relegationPtsAccumulated = 0; 
                    } else {
                        senderUpdates.relegationPtsAccumulated = admin.firestore.FieldValue.increment(growthPtsToAdd);
                    }
                }
            }
            
            let targetUpdates = { 
                textAura: admin.firestore.FieldValue.increment(auraIncrease), 
                aura: admin.firestore.FieldValue.increment(auraIncrease), 
                auraToday: admin.firestore.FieldValue.increment(auraIncrease), 
                coins: admin.firestore.FieldValue.increment(coinsReceived), 
                xp: newXp, 
                level: newLevel 
            };

            const targetData = targetDoc.data();
            let isCoupleGift = false;
            let isBlessingGift = false;

            if (targetData.cpPartner) {
                const points = Math.floor(price / 5);
                if (targetData.cpPartner === senderId) {
                    targetUpdates.cpLove = admin.firestore.FieldValue.increment(points);
                    senderUpdates.cpLove = admin.firestore.FieldValue.increment(points);
                    isCoupleGift = true;
                } else {
                    targetUpdates.cpBlessing = admin.firestore.FieldValue.increment(points);
                    const partnerRef = db.collection("userProfiles").doc(targetData.cpPartner);
                    t.update(partnerRef, { cpBlessing: admin.firestore.FieldValue.increment(points) });
                    isBlessingGift = true;
                }
            }
            
            if (senderId === targetId) {
                const netCoins = isPackageGift ? coinsReceived : (coinsReceived - price);
                const mergedUpdates = { 
                    ...senderUpdates, 
                    ...targetUpdates, 
                    coins: admin.firestore.FieldValue.increment(netCoins) 
                };
                t.update(senderRef, mergedUpdates);
            } else {
                t.update(senderRef, senderUpdates);
                t.update(targetRef, targetUpdates);
            }

            if (isCoupleGift || isBlessingGift) {
                const coupleId = [targetId, targetData.cpPartner].sort().join('_');
                const coupleGiftLogRef = db.collection('coupleGifts').doc(coupleId).collection('logs').doc();
                const points = Math.floor(price / 5);
                t.set(coupleGiftLogRef, {
                    senderId,
                    senderName: senderData.username || 'Unknown',
                    targetId,
                    giftId: baseGiftId,
                    giftName: name,
                    price,
                    pointsGiven: points,
                    type: isCoupleGift ? 'love' : 'blessing',
                    timestamp: admin.firestore.FieldValue.serverTimestamp()
                });

                // Update the couples collection directly
                const coupleRef = db.collection('couples').doc(coupleId);
                const coupleUpdate = {
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                };
                if (isCoupleGift) {
                    coupleUpdate.cpLove = admin.firestore.FieldValue.increment(points);
                } else {
                    coupleUpdate.cpBlessing = admin.firestore.FieldValue.increment(points);
                }
                t.set(coupleRef, coupleUpdate, { merge: true });
            }

            const currentSenderCount = senderGiftLogDoc.exists ? (senderGiftLogDoc.data().count || 0) : 0;
            const newSenderCount = currentSenderCount + 1;
            t.set(senderGiftLogRef, { count: newSenderCount, lastSentAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });

            const currentTopSenderCount = giftInventoryDoc.exists ? (giftInventoryDoc.data().topSenderCount || 0) : 0;
            
            let inventoryUpdates = {
                name: name,
                count: admin.firestore.FieldValue.increment(1),
                totalCoinsGenerated: admin.firestore.FieldValue.increment(coinsReceived),
                totalAuraGenerated: admin.firestore.FieldValue.increment(auraIncrease),
                lastReceivedAt: admin.firestore.FieldValue.serverTimestamp()
            };

            if (newSenderCount > currentTopSenderCount) {
                inventoryUpdates.topSenderId = senderId;
                inventoryUpdates.topSenderAvatar = senderDoc.data().photoURL || null;
                inventoryUpdates.topSenderCount = newSenderCount;
            }

            t.set(giftInventoryRef, inventoryUpdates, { merge: true });

            const supporterRef = targetRef.collection("supporters").doc(senderId);
            t.set(supporterRef, {
                senderId: senderId,
                senderName: senderDoc.data().username || "Someone",
                senderPhotoURL: senderDoc.data().photoURL || null,
                totalAuraGiven: admin.firestore.FieldValue.increment(auraIncrease),
                totalCoinsGiven: admin.firestore.FieldValue.increment(coinsReceived),
                totalGiftsSent: admin.firestore.FieldValue.increment(1),
                lastGiftAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            const senderName = senderDoc.data().username || "Someone";
            const targetName = targetDoc.data().username || "Someone";
            const giftName = name || "Gift";
            const isQuickGift = type === 'egg' || type === 'flower';

            let messageText = '';
            if (isQuickGift) {
                messageText = `🎁 ${senderName}: Send ${targetName} 1 ${giftName}, You are really awesome! (${targetName} gained +${auraIncrease} Aura and +${coinsReceived} Coins)`;
            } else {
                messageText = `🔔 ${senderName} gifted ${targetName} a "${giftName}". ${targetName} gained +${auraIncrease} Aura and +${coinsReceived} Coins.`;
            }

            if (collectionName !== 'gameSessions') {
                const subcollName = collectionName === 'families' ? 'messages' : 'chatMessages';
                const chatRef = db.collection(collectionName).doc(roomId).collection(subcollName).doc();
                t.set(chatRef, { 
                    gameSessionId: roomId, 
                    senderUserId: 'system', 
                    messageText: messageText, 
                    sentAt: admin.firestore.FieldValue.serverTimestamp(),
                    createdAt: admin.firestore.FieldValue.serverTimestamp() // Family chat uses createdAt
                });
                emittedChatId = chatRef.id;
            } else {
                emittedChatId = `gift_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            }
            emittedMessageText = messageText;

            if (collectionName === 'families' && senderMemberDoc && senderMemberDoc.exists) {
                const memberData = senderMemberDoc.data();
                const today = new Date().toISOString().split('T')[0];
                let dailyTasks = memberData.dailyTasks || { date: today, progress: {}, claimed: [] };
                if (dailyTasks.date !== today) dailyTasks = { date: today, progress: {}, claimed: [] };
                if (!dailyTasks.progress) dailyTasks.progress = {};
                
                dailyTasks.progress.sendGifts = (dailyTasks.progress.sendGifts || 0) + 1;
                dailyTasks.progress.loveFamily = (dailyTasks.progress.loveFamily || 0) + price;
                
                t.update(senderMemberRef, { dailyTasks });
            }

            if (collectionName === 'voiceSessions' && roomDoc && roomDoc.exists) {
                const roomData = roomDoc.data();
                
                const todayStr = new Date().toISOString().split('T')[0];
                const d = new Date();
                d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay()||7));
                const weekNo = Math.ceil((((d - new Date(Date.UTC(d.getUTCFullYear(),0,1))) / 86400000) + 1)/7);
                const weekStr = `${d.getUTCFullYear()}-W${weekNo}`;

                const currentTotalExp = roomData.exp || 0;
                const currentDailyExp = roomData.dailyDate === todayStr ? (roomData.dailyExp || 0) : 0;
                
                const roomExpToAdd = Math.floor(price / 10);
                
                // --- FIX: Accumulate ALL roomRef updates into one object ---
                // Firestore transactions do NOT allow multiple t.update() calls on the same doc.
                // Previously, exp update + pkState score update were separate calls, causing the
                // second to silently fail (or override the first), leaving PK scores stuck at 0.
                const roomUpdates = {};

                if (roomExpToAdd > 0) {
                    const newTotalExp = currentTotalExp + roomExpToAdd;
                    roomUpdates.exp = newTotalExp;
                    roomUpdates.level = getRoomLevel(newTotalExp);
                    roomUpdates.dailyExp = currentDailyExp + roomExpToAdd;
                    roomUpdates.dailyDate = todayStr;
                    roomUpdates.expToday = admin.firestore.FieldValue.increment(roomExpToAdd);
                }

                let dailyGold = 0, weeklyGold = 0, totalGold = 0;
                if (contribDoc && contribDoc.exists) {
                    const cData = contribDoc.data();
                    totalGold = cData.totalGold || 0;
                    dailyGold = cData.dailyDate === todayStr ? (cData.dailyGold || 0) : 0;
                    weeklyGold = cData.weeklyDate === weekStr ? (cData.weeklyGold || 0) : 0;
                }

                t.set(contribRef, {
                    userId: senderId,
                    username: senderName,
                    photoURL: senderDoc.data().photoURL || null,
                    totalGold: totalGold + price,
                    dailyGold: dailyGold + price,
                    weeklyGold: weeklyGold + price,
                    dailyDate: todayStr,
                    weeklyDate: weekStr,
                    lastUpdated: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                if (roomData.pkState && roomData.pkState.status === 'playing' && roomData.pkState.rule === 'gifts') {
                    const targetSeatStr = Object.keys(roomData.players || {}).find(k => roomData.players[k] && roomData.players[k].id === targetId);
                    
                    if (targetSeatStr) {
                        const s = parseInt(targetSeatStr);
                        const numMics = roomData.numMics || 9;
                        let team = null;
                        
                        if (roomData.pkState.mode === '1v1') {
                            if (numMics === 13) { team = (s === 9) ? 'red' : ((s === 12) ? 'blue' : null); } 
                            else { team = (s === 5) ? 'red' : ((s === 8) ? 'blue' : null); }
                        } else {
                            if (numMics === 13) { team = [1, 2, 5, 6, 9, 10].includes(s) ? 'red' : ([3, 4, 7, 8, 11, 12].includes(s) ? 'blue' : null); } 
                            else { team = [1, 2, 5, 6].includes(s) ? 'red' : ([3, 4, 7, 8].includes(s) ? 'blue' : null); }
                        }

                        if (team === 'red') {
                            roomUpdates['pkState.redScore'] = admin.firestore.FieldValue.increment(auraIncrease);
                            ioInstance.to(roomId).emit("voice_room_update", { type: 'PK_SCORE', team: 'red', amount: auraIncrease, roomId });
                            pkRamUpdate = { team: 'red', amount: auraIncrease, targetId };
                        } else if (team === 'blue') {
                            roomUpdates['pkState.blueScore'] = admin.firestore.FieldValue.increment(auraIncrease);
                            ioInstance.to(roomId).emit("voice_room_update", { type: 'PK_SCORE', team: 'blue', amount: auraIncrease, roomId });
                            pkRamUpdate = { team: 'blue', amount: auraIncrease, targetId };
                        }

                        // Track individual PK score and unlock gift if >= 100,000
                        const currentIndividualScore = (roomData.pkState.playerScores && roomData.pkState.playerScores[targetId]) || 0;
                        const newIndividualScore = currentIndividualScore + auraIncrease;
                        
                        roomUpdates[`pkState.playerScores.${targetId}`] = admin.firestore.FieldValue.increment(auraIncrease);
                        
                        if (currentIndividualScore < 100000 && newIndividualScore >= 100000) {
                            const unlockDuration = 3 * 24 * 60 * 60 * 1000; // 3 days
                            t.set(targetRef, { 
                                pkGiftUnlockedUntil: Date.now() + unlockDuration,
                                titles: { pk_champ: Date.now() + unlockDuration }
                            }, { merge: true });

                            // Trigger global notification for PK Unlock
                            ioInstance.emit('global_gift_alert', {
                                id: `PK_UNLK_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                                isPkUnlock: true,
                                receiverName: targetData.username || "Someone",
                                receiverDisplayId: targetData.displayId || targetId,
                                roomId: roomId
                            });
                        }
                    }
                }

                // Single consolidated t.update() for all room document changes
                if (Object.keys(roomUpdates).length > 0) {
                    t.update(roomRef, roomUpdates);
                }
            }

            if (collectionName === 'families' && familyDoc && familyDoc.exists) {
                const todayStr = new Date().toISOString().split('T')[0];
                const senderRole = senderData.familyRole || 'member';
                let maxLimit = 10000;
                if (senderRole === 'leader') maxLimit = 30000;
                else if (senderRole === 'deputy') maxLimit = 20000;
                else if (senderRole === 'admin') maxLimit = 15000;

                let currentDaily = 0;
                if (senderMemberDoc && senderMemberDoc.exists) {
                    const memberData = senderMemberDoc.data();
                    if (memberData.dailyGiftActivenessDate === todayStr) {
                        currentDaily = memberData.dailyGiftActiveness || 0;
                    }
                }

                // Every 10 Gold's worth of gift gives 1 Activeness. Gifts worth less than 10 Gold do not.
                const requestedActiveness = Math.floor(price / 10);
                if (requestedActiveness > 0) {
                    let activenessToAdd = requestedActiveness;
                    if (currentDaily + activenessToAdd > maxLimit) {
                        activenessToAdd = maxLimit - currentDaily;
                    }

                    if (activenessToAdd > 0) {
                        t.update(familyRef, {
                            activeness: admin.firestore.FieldValue.increment(activenessToAdd),
                            weeklyActiveness: admin.firestore.FieldValue.increment(activenessToAdd),
                        });
                        
                        if (senderMemberRef && senderMemberDoc.exists) {
                            t.update(senderMemberRef, {
                                weeklyActiveness: admin.firestore.FieldValue.increment(activenessToAdd),
                                totalActiveness: admin.firestore.FieldValue.increment(activenessToAdd),
                                dailyGiftActiveness: currentDaily + activenessToAdd,
                                dailyGiftActivenessDate: todayStr
                            });
                        }
                    }
                }
            }
        }
    });

    // --- MIRROR PK SCORES INTO RAM CACHE ---
    // The Firestore transaction only updates the database. The in-memory RAM cache
    // (activeRoomRAM) is what FULL_SYNC uses when a player rejoins. Without this,
    // a rejoining player always sees redScore=0 / blueScore=0 because the RAM is stale.
    if (pkRamUpdate && collectionName === 'voiceSessions' && activeRoomRAM.has(roomId)) {
        const ramRoom = activeRoomRAM.get(roomId);
        if (ramRoom.pkState) {
            if (pkRamUpdate.team === 'red') {
                ramRoom.pkState.redScore = (ramRoom.pkState.redScore || 0) + pkRamUpdate.amount;
            } else if (pkRamUpdate.team === 'blue') {
                ramRoom.pkState.blueScore = (ramRoom.pkState.blueScore || 0) + pkRamUpdate.amount;
            }
            if (!ramRoom.pkState.playerScores) ramRoom.pkState.playerScores = {};
            ramRoom.pkState.playerScores[pkRamUpdate.targetId] = 
                (ramRoom.pkState.playerScores[pkRamUpdate.targetId] || 0) + pkRamUpdate.amount;
        }
    }

    if (emittedChatId) {
        // Transaction succeeded — broadcast the confirmed gift to the room
        const { _socketId, ...broadcastData } = data;

        if (data.comboId && !data.isPackageGift) {
            const prevCombo = activeRoomComboCounts.get(data.comboId);
            const currentComboCount = (prevCombo?.count || 0) + 1;
            activeRoomComboCounts.set(data.comboId, { count: currentComboCount, lastUpdated: Date.now() });
            broadcastData.comboCount = currentComboCount;
        }

        ioInstance.to(roomId).emit("receive_gift", broadcastData);

        if (roomService) {
            try {
                const giftPayload = new TextEncoder().encode(JSON.stringify({ type: 'GIFT', payload: broadcastData }));
                roomService.sendData(roomId, giftPayload, 1, []).catch(e => console.error(e));
            } catch (e) { console.error("LiveKit Gift Broadcast Error:", e); }
        }

        const msgPayload = {
            id: emittedChatId,
            senderUserId: 'system',
            messageText: emittedMessageText,
            sentAt: Date.now(),
            isSystem: true
        };
        try {
            const encoded = new TextEncoder().encode(JSON.stringify({ type: 'CHAT_MESSAGE', payload: msgPayload }));
            roomService.sendData(roomId, encoded, 1);
        } catch(e) { console.error("LiveKit System Broadcast Error:", e); }

        if (price >= 60000) {
            ioInstance.emit('global_gift_alert', {
                id: `GIFT_ALERT_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                amount: price,
                senderName: outSenderName,
                receiverName: outTargetName,
                giftName: outGiftName,
                roomId: roomId
            });
        }
    } else if (data._socketId) {
        // Transaction failed (insufficient coins) — notify the sender
        ioInstance.to(data._socketId).emit("error_message", { message: "Gift failed: insufficient coins." });
    }
}

function clearLobbyTimer(roomId) {
    if (lobbyTimers.has(roomId)) {
        clearTimeout(lobbyTimers.get(roomId));
        lobbyTimers.delete(roomId);
    }
}

async function processToggleReady(roomCode, userId, isReady, io, db, admin) {
    io.to(roomCode).emit("player_ready_changed", { userId, isReady });

    try {
        const gameSessionRef = db.collection("gameSessions").doc(roomCode);
        let gameToStartRef = null;

        await db.runTransaction(async (transaction) => {
            const sessionDoc = await transaction.get(gameSessionRef);
            if (!sessionDoc.exists) return;

            const sessionData = sessionDoc.data();
            if (sessionData.status !== "pending") return;

            const currentPlayersMap = sessionData.players || {};
            const readyPlayers = sessionData.readyPlayers || [];

            const seatIndex = Object.keys(currentPlayersMap).find((key) => currentPlayersMap[key]?.id === userId);
            if (seatIndex === undefined) return;

            const newReadyList = isReady
                ? [...new Set([...readyPlayers, userId])]
                : readyPlayers.filter((id) => id !== userId);

            // Determine actual seated players from the physical players map
            const actualSeatedIds = Object.keys(currentPlayersMap)
                .map((key) => currentPlayersMap[key]?.id)
                .filter(Boolean);

            const maxPlayers = sessionData.maxPlayers || 6;
            const participants = actualSeatedIds.slice(0, maxPlayers);
            const isRoomFull = actualSeatedIds.length >= maxPlayers;
            const isEveryoneReady = isRoomFull && participants.every((id) => newReadyList.includes(id));

            if (isRoomFull && isEveryoneReady) {
                clearLobbyTimer(roomCode);
                cleanUpRoomStallState(roomCode);

                const newGameNumber = (sessionData.currentGameNumber || 0) + 1;
                const newGameDocRef = gameSessionRef.collection("games").doc(String(newGameNumber));

                const existingPlayerUserIds = sessionData.playerUserIds || [];
                const allRoomUsers = [...new Set([...existingPlayerUserIds, ...participants])];

                const sessionUpdateData = {
                    status: "playing",
                    currentGameNumber: newGameNumber,
                    readyPlayers: [], 
                    seatedPlayerUserIds: participants,
                    playerUserIds: allRoomUsers,
                    emptySeats: 0,
                    isServerRallyActive: false,
                    rallyStartedAt: admin.firestore.FieldValue.delete()
                };

                Object.keys(currentPlayersMap).forEach((idx) => {
                    if (currentPlayersMap[idx]) {
                        sessionUpdateData[`players.${idx}.ready`] = false;
                    }
                });

                const cats = ["Other", "Sports", "City/Building", "Animals/Plants/Nature", "Life", "Food", "Character/Profession", "Random"];
                const shuffled = cats.sort(() => 0.5 - Math.random());

                const newGameData = {
                    gameNumber: newGameNumber,
                    status: "starting", 
                    participants: participants,
                    eliminatedPlayerIds: [],
                    categoryVotes: {},
                    gameData: null,
                    currentRoundNumber: 1,
                    votes: {},
                    pkPlayers: [],
                    rounds: {},
                    votingCategories: shuffled.slice(0, 6)
                };

                transaction.update(gameSessionRef, sessionUpdateData);
                transaction.set(newGameDocRef, newGameData);
                
                gameToStartRef = newGameDocRef;
                
            } else {
                transaction.update(gameSessionRef, {
                    [`players.${seatIndex}.ready`]: isReady,
                    readyPlayers: newReadyList,
                    seatedPlayerUserIds: participants
                });
            }
        });

        if (gameToStartRef) {
            await gameToStartRef.update({
                status: 'voting',
                categoryVotingStartsAt: admin.firestore.FieldValue.serverTimestamp()
            });
        }
    } catch (error) { 
        console.error("Error toggling ready state:", error);
    }
}

// --- SOCKET.IO FIREBASE AUTHENTICATION MIDDLEWARE ---
io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
    if (token) {
        try {
            const decodedToken = await admin.auth().verifyIdToken(token);
            socket.user = { uid: decodedToken.uid };
        } catch (err) {
            console.warn(`[Socket Auth] Invalid token from socket ${socket.id}:`, err.message);
            socket.user = null;
        }
    } else {
        socket.user = null;
    }
    next();
});

function verifySocketIdentity(socket, targetUserId) {
    if (!targetUserId) return false;
    if (socket.user && socket.user.uid) {
        return socket.user.uid === targetUserId;
    }
    if (socket.userId && socket.userId === targetUserId) {
        return true;
    }
    const sessionUser = socketUserMap.get(socket.id);
    if (sessionUser && sessionUser.userId) {
        return sessionUser.userId === targetUserId;
    }
    if (!socket.user && !socket.userId) {
        socket.userId = targetUserId;
        return true;
    }
    return false;
}

io.on("connection", (socket) => {
  console.log("🟢 A player connected: ", socket.id);

  socket.on("authenticate", async (token) => {
      try {
          const decodedToken = await admin.auth().verifyIdToken(token);
          socket.user = { uid: decodedToken.uid };
          socket.userId = decodedToken.uid;
          const existingSocketId = onlinePlayers.get(decodedToken.uid);
          if (existingSocketId && existingSocketId !== socket.id) {
              io.to(existingSocketId).emit("force_logout", { message: "Logged in from another device." });
              const oldSocket = io.sockets.sockets.get(existingSocketId);
              if (oldSocket) {
                  oldSocket.disconnect(true);
              }
          }

          onlinePlayers.set(decodedToken.uid, socket.id);
          db.collection("userProfiles").doc(decodedToken.uid).update({
              isOnline: true,
              lastActive: admin.firestore.FieldValue.serverTimestamp()
          }).catch(() => {});
      } catch (err) {}
  });

  socket.on("register_online", async (data) => {
      const userId = typeof data === 'object' ? data.userId : data;
      if (!userId) return;
      if (socket.user && socket.user.uid && socket.user.uid !== userId) return;
      socket.userId = userId;
      const existingSocketId = onlinePlayers.get(userId);
      if (existingSocketId && existingSocketId !== socket.id) {
          io.to(existingSocketId).emit("force_logout", { message: "Logged in from another device." });
          const oldSocket = io.sockets.sockets.get(existingSocketId);
          if (oldSocket) {
              oldSocket.disconnect(true);
          }
      }

      onlinePlayers.set(userId, socket.id);
      db.collection("userProfiles").doc(userId).update({
          isOnline: true,
          lastActive: admin.firestore.FieldValue.serverTimestamp()
      }).catch(() => {});
  });
  socket.on("leave_room", (roomCode) => {
      socket.leave(roomCode);
  });

  socket.on("join_room", async (data) => {
    const roomCode = typeof data === 'object' ? (data.roomCode || data.roomId) : data;
    if (!roomCode) return;
    let userId = typeof data === 'object' ? data.userId : null;
    const passedUsername = typeof data === 'object' ? data.username : null;
    
    // 🛑 STRICT SECURITY: If socket is authenticated via Firebase ID token, strictly enforce their real UID
    if (socket.user && socket.user.uid) {
        userId = socket.user.uid;
    }
    
    socket.join(roomCode);

    if (userId) {
        socket.userId = userId;
        onlinePlayers.set(userId, socket.id);
        socketUserMap.set(socket.id, { userId, roomId: roomCode });
        db.collection("userProfiles").doc(userId).update({
            isOnline: true,
            lastActive: admin.firestore.FieldValue.serverTimestamp()
        }).catch(() => {});
        
        if (!roomCode.startsWith('VR')) {
            if (!activeGameRoomPlayers.has(roomCode)) {
                activeGameRoomPlayers.set(roomCode, new Set());
            }
            const roomUsers = activeGameRoomPlayers.get(roomCode);
            const userKey = `${roomCode}_${userId}`;
            const lastTime = lastEnteredGameRoomTimes.get(userKey) || 0;
            const now = Date.now();

            if (!socket.announcedRooms) socket.announcedRooms = new Set();
            const isFreshSocket = !socket.announcedRooms.has(roomCode);
            const shouldAnnounce = isFreshSocket && (!roomUsers.has(userId) || (now - lastTime > 3000));

            if (shouldAnnounce) {
                socket.announcedRooms.add(roomCode);
                roomUsers.add(userId);
                lastEnteredGameRoomTimes.set(userKey, now);

                (async () => {
                    try {
                        let displayName = passedUsername;
                        if (!displayName) {
                            const uDoc = await db.collection("userProfiles").doc(userId).get();
                            if (uDoc.exists) displayName = uDoc.data()?.username;
                        }
                        displayName = displayName || "A player";

                        const msgPayload = {
                            id: `join_${roomCode}_${userId}_${Date.now()}`,
                            roomId: roomCode,
                            senderUserId: 'system',
                            messageText: `🔔 ${displayName} has entered the room.`,
                            sentAt: Date.now(),
                            isSystem: true
                        };

                        io.to(roomCode).emit("receive_message", msgPayload);
                        socket.emit("receive_message", msgPayload);
                    } catch (e) {
                        console.error("Error broadcasting join message:", e);
                    }
                })();
            }

            try {
                const sessionRef = db.collection("gameSessions").doc(roomCode);
                await db.runTransaction(async (t) => {
                    const doc = await t.get(sessionRef);
                    if (!doc.exists) return;
                    const d = doc.data();
                    const players = d.players || {};
                    const seatIndex = Object.keys(players).find(k => players[k]?.id === userId);
                    const updates = {
                        playerUserIds: admin.firestore.FieldValue.arrayUnion(userId)
                    };
                    if (seatIndex && players[seatIndex].offline) {
                        updates[`players.${seatIndex}.offline`] = admin.firestore.FieldValue.delete();
                    }
                    t.update(sessionRef, updates);
                });
            } catch (e) {}
        }
    }
  });

  socket.on("voice_music_state", (data) => {
      io.to(data.roomId).emit("voice_music_state_update", data);
  });

  socket.on("disconnect", async () => {
    console.log("🔴 A player disconnected: ", socket.id);
    
    const offlineUserId = socket.userId || socket.user?.uid || socketUserMap.get(socket.id)?.userId;
    if (offlineUserId && onlinePlayers.get(offlineUserId) === socket.id) {
        onlinePlayers.delete(offlineUserId);
        db.collection("userProfiles").doc(offlineUserId).update({
            isOnline: false,
            lastActive: admin.firestore.FieldValue.serverTimestamp()
        }).catch(() => {});
    }

    const userInfo = socketUserMap.get(socket.id);
    if (userInfo) {
        const { userId, roomId } = userInfo;
        socketUserMap.delete(socket.id);
        
        if (roomId && !roomId.startsWith('VR')) {
            const roomUsers = activeGameRoomPlayers.get(roomId);
            if (roomUsers) {
                io.in(roomId).fetchSockets().then(sockets => {
                    const hasOther = sockets.some(s => s.id !== socket.id && (s.userId === userId || socketUserMap.get(s.id)?.userId === userId));
                    if (!hasOther) {
                        roomUsers.delete(userId);
                        lastEnteredGameRoomTimes.delete(`${roomId}_${userId}`);
                    }
                }).catch(() => {
                    roomUsers.delete(userId);
                    lastEnteredGameRoomTimes.delete(`${roomId}_${userId}`);
                });
            }
        }

        try {
            const sessionRef = db.collection("gameSessions").doc(roomId);
            await db.runTransaction(async (t) => {
                const doc = await t.get(sessionRef);
                if (!doc.exists) return;
                const d = doc.data();
                
                if (d.status === 'playing') {
                    const players = d.players || {};
                    const seatIndex = Object.keys(players).find(k => players[k]?.id === userId);
                    if (seatIndex && !players[seatIndex].quit) {
                        t.update(sessionRef, { [`players.${seatIndex}.offline`]: true });
                    }
                } else if (d.status === 'pending') {
                    const players = d.players || {};
                    const foundSeat = Object.keys(players).find(k => players[k]?.id === userId);
                    const userWasSeated = (d.seatedPlayerUserIds || []).includes(userId) || foundSeat !== undefined;
                    const updates = {
                        playerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                        seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                        readyPlayers: admin.firestore.FieldValue.arrayRemove(userId)
                    };
                    if (userWasSeated) {
                        updates.emptySeats = admin.firestore.FieldValue.increment(1);
                        Object.keys(players).forEach(k => {
                            if (players[k]?.id === userId) {
                                updates[`players.${k}`] = admin.firestore.FieldValue.delete();
                            }
                        });
                    }
                    t.update(sessionRef, updates);
                    if (foundSeat !== undefined) {
                        io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: parseInt(foundSeat), userId });
                    }
                }
            });

            const sessionDoc = await db.collection("gameSessions").doc(roomId).get();
            const d = sessionDoc.data();
            if (d && d.status === 'playing') {
                const gameRef = db.collection("gameSessions").doc(roomId).collection("games").doc(String(d.currentGameNumber));
                const gameDoc = await gameRef.get();
                if (gameDoc.exists) {
                    const gData = gameDoc.data();
                    const currentSpeakerId = gData.turnOrder?.[gData.currentPlayerIndex || 0];
                    if (currentSpeakerId === userId && (gData.status === 'describing' || gData.status === 'pk_describing')) {
                        await gameRef.update({
                            skipTurnOf: userId,
                            skipTimestamp: admin.firestore.FieldValue.serverTimestamp()
                        });
                    }
                }
            } else if (d && d.status === 'pending') {
                checkAndEvacuateBots(roomId, io, db, admin);
            }
        } catch(e) {}
    }
  });

  socket.on("start_lobby_timer", (roomId) => {
      if (lobbyTimers.has(roomId)) return; 
      const timerId = setTimeout(async () => {
          lobbyTimers.delete(roomId); 
          try {
              const gameSessionRef = db.collection("gameSessions").doc(roomId);
              const sessionDoc = await gameSessionRef.get();
              if (!sessionDoc.exists) return;
              const sessionData = sessionDoc.data();
              
              if (sessionData.status !== "pending") return;
              const seatedPlayerIds = sessionData.seatedPlayerUserIds || [];
              if (seatedPlayerIds.length !== sessionData.maxPlayers) return;

              const playersMap = sessionData.players || {};
              const unreadyBotIds = [];
              const kickedPlayerIds = [];

              Object.keys(playersMap).forEach(seatIndex => {
                  const player = playersMap[seatIndex];
                  if (player && player.ready === false) {
                      if (isBot(player.id)) {
                          unreadyBotIds.push(player.id);
                      } else {
                          kickedPlayerIds.push({ id: player.id, seatIndex: parseInt(seatIndex) });
                      }
                  }
              });

              // 1. If any real human was unready after 15s timeout, lift them up!
              if (kickedPlayerIds.length > 0) {
                  await db.runTransaction(async (transaction) => {
                      const freshDoc = await transaction.get(gameSessionRef);
                      if (!freshDoc.exists || freshDoc.data().status !== "pending") return;

                      const updates = {};
                      const humanIds = kickedPlayerIds.map(p => p.id);
                      updates.seatedPlayerUserIds = admin.firestore.FieldValue.arrayRemove(...humanIds);
                      updates.readyPlayers = admin.firestore.FieldValue.arrayRemove(...humanIds);
                      updates.playerUserIds = admin.firestore.FieldValue.arrayUnion(...humanIds);
                      updates.emptySeats = admin.firestore.FieldValue.increment(humanIds.length);

                      kickedPlayerIds.forEach(p => {
                          updates[`players.${p.seatIndex}`] = admin.firestore.FieldValue.delete();
                          io.to(roomId).emit("room_update_received", { type: 'LIFT_UP', seatIndex: p.seatIndex, userId: p.id });
                      });

                      io.to(roomId).emit("receive_message", {
                          id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                          roomId,
                          senderUserId: 'system',
                          messageText: `🔔 You haven't got ready in a long time and are lifted up by the system.`,
                          sentAt: Date.now(),
                          isSystem: true
                      });

                      transaction.update(gameSessionRef, updates);
                  });

                  checkAndEvacuateBots(roomId, io, db, admin);
                  handleUnreadyPlayerLifted(roomId, io, db, admin, processToggleReady);
                  return;
              }

              // Note: Bots are managed by the stall coordinator and will rotate every 20-30s until main room timer expires
          } catch (error) { 
              console.error("Error in start_lobby_timer:", error);
          }
      }, 15000); 
      lobbyTimers.set(roomId, timerId);
  });

  socket.on("cancel_lobby_timer", async (roomId) => {
      try {
          const doc = await db.collection("gameSessions").doc(roomId).get();
          if (doc.exists) {
              const d = doc.data();
              if (d.status === 'pending' && (d.seatedPlayerUserIds || []).length === d.maxPlayers) return; 
          }
          clearLobbyTimer(roomId);
      } catch (err) { clearLobbyTimer(roomId); }
  });

  socket.on("activate_server_rally", async (data, callback) => {
      const { roomId, userId } = data;
      if (!verifySocketIdentity(socket, userId)) {
          console.error(`Blocked unauthorized activate_server_rally attempt by ${socket.user?.uid || 'unauth'}`);
          if (callback) callback({ success: false, error: 'Unauthorized' });
          return;
      }
      try {
          const result = await db.runTransaction(async (t) => {
              const sessionRef = db.collection('gameSessions').doc(roomId);
              const userRef = db.collection('userProfiles').doc(userId);

              const [sessionDoc, userDoc] = await Promise.all([t.get(sessionRef), t.get(userRef)]);

              if (!sessionDoc.exists || !userDoc.exists) return { success: false, error: 'Not found' };
              
              const sessionData = sessionDoc.data();
              const userData = userDoc.data();

              if (!(sessionData.playerUserIds || []).includes(userId)) return { success: false, error: 'You must be in the room to activate rally.' };
              if (sessionData.isServerRallyActive) return { success: false, error: 'Rally already active.' };
              if ((userData.coins || 0) < 50) return { success: false, error: 'Insufficient coins. 50 required.' };

              t.update(userRef, { coins: admin.firestore.FieldValue.increment(-50) });
              t.update(sessionRef, { isServerRallyActive: true, rallyStartedAt: admin.firestore.FieldValue.serverTimestamp() });

              io.to(roomId).emit("receive_message", {
                  id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                  roomId,
                  senderUserId: 'system',
                  messageText: `🔔 ${userData.username} activated Server Rally! Searching for players...`,
                  sentAt: Date.now(),
                  isSystem: true
              });

              return { success: true };
          });

          if (result.success) {
              io.to(roomId).emit("room_update_received", { type: 'RALLY_ACTIVATED' });
              setTimeout(async () => {
                  try {
                      const sessionRef = db.collection('gameSessions').doc(roomId);
                      await db.runTransaction(async (t) => {
                          const doc = await t.get(sessionRef);
                          if (doc.exists && doc.data().isServerRallyActive && doc.data().status === 'pending') {
                              t.update(sessionRef, { isServerRallyActive: false });
                              io.to(roomId).emit("receive_message", {
                                  id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
                                  roomId,
                                  senderUserId: 'system',
                                  messageText: `🔔 Server Rally has expired.`,
                                  sentAt: Date.now(),
                                  isSystem: true
                              });
                          }
                      });
                  } catch (e) { }
              }, 5 * 60 * 1000);
          }

          if (callback) callback(result);
      } catch (error) { if (callback) callback({ success: false, error: 'Transaction failed' }); }
  });

  socket.on("request_auto_match", async (data, callback) => {
      const { gameMode, userId, username, photoURL } = data;
      if (!verifySocketIdentity(socket, userId)) {
          console.error(`Blocked unauthorized request_auto_match attempt by ${socket.user?.uid || 'unauth'}`);
          if (callback) callback({ success: false, error: 'Unauthorized' });
          return;
      }
      try {
          const sessionsRef = db.collection('gameSessions');
          let bestRoomDoc = null;

          const rallySnapshot = await sessionsRef
              .where('status', '==', 'pending')
              .where('gameMode', '==', gameMode)
              .where('isServerRallyActive', '==', true)
              .where('emptySeats', '>', 0)
              .orderBy('emptySeats', 'asc')
              .limit(10)
              .get();

          if (!rallySnapshot.empty) bestRoomDoc = rallySnapshot.docs.find(doc => !doc.data().password);

          if (!bestRoomDoc) {
              const normalSnapshot = await sessionsRef
                  .where('status', '==', 'pending')
                  .where('gameMode', '==', gameMode)
                  .where('emptySeats', '>', 0)
                  .orderBy('emptySeats', 'asc')
                  .limit(10)
                  .get();

              if (!normalSnapshot.empty) bestRoomDoc = normalSnapshot.docs.find(doc => !doc.data().password);
          }

          // If no rooms with emptySeats > 0, find a room that has seated BOTS that can be replaced!
          if (!bestRoomDoc) {
              const fullSnapshot = await sessionsRef
                  .where('status', '==', 'pending')
                  .where('gameMode', '==', gameMode)
                  .limit(20)
                  .get();

              if (!fullSnapshot.empty) {
                  const candidateRooms = fullSnapshot.docs.filter(doc => {
                      const d = doc.data();
                      if (d.password) return false;
                      const seated = d.seatedPlayerUserIds || [];
                      return seated.some(id => isBot(id));
                  });

                  if (candidateRooms.length > 0) {
                      candidateRooms.sort((a, b) => {
                          const aReal = (a.data().seatedPlayerUserIds || []).filter(id => !isBot(id)).length;
                          const bReal = (b.data().seatedPlayerUserIds || []).filter(id => !isBot(id)).length;
                          return bReal - aReal;
                      });
                      bestRoomDoc = candidateRooms[0];
                  }
              }
          }

          if (bestRoomDoc) {
              const roomId = bestRoomDoc.id;
              const playerInfo = { id: userId, username, photoURL, ready: false };

              const result = await db.runTransaction(async (t) => {
                  const doc = await t.get(sessionsRef.doc(roomId));
                  if (!doc.exists) return { success: false };
                  const d = doc.data();
                  const currentPlayers = d.players || {};
                  const seatedIds = d.seatedPlayerUserIds || [];

                  if (seatedIds.includes(userId)) {
                      const existingSeat = Object.keys(currentPlayers).find(key => currentPlayers[key]?.id === userId);
                      return { success: true, seatIndex: existingSeat };
                  }
                  
                  let targetSeat = null;
                  let botToEvictId = null;

                  for (let i = 0; i < d.maxPlayers; i++) {
                      if (!currentPlayers[i]) { targetSeat = i; break; }
                  }

                  // If no empty seat, find a seat occupied by a bot to evict
                  if (targetSeat === null) {
                      for (let i = d.maxPlayers - 1; i >= 0; i--) {
                          const p = currentPlayers[i];
                          if (p && p.id && isBot(p.id)) {
                              targetSeat = i;
                              botToEvictId = p.id;
                              if (!p.ready) break; // Prefer unready stall bot!
                          }
                      }
                  }

                  if (targetSeat === null) return { success: false }; 

                  let newSeated = [...(d.seatedPlayerUserIds || [])];
                  let newPlayersList = [...(d.playerUserIds || [])];

                  if (botToEvictId) {
                      newSeated = newSeated.filter(id => id !== botToEvictId);
                      newPlayersList = newPlayersList.filter(id => id !== botToEvictId);
                  }
                  if (!newSeated.includes(userId)) newSeated.push(userId);
                  newSeated = [...new Set(newSeated)].slice(0, d.maxPlayers || 6);
                  if (!newPlayersList.includes(userId)) newPlayersList.push(userId);

                  const updatePayload = {
                      [`players.${targetSeat}`]: playerInfo,
                      seatedPlayerUserIds: newSeated,
                      playerUserIds: newPlayersList,
                  };

                  if (botToEvictId) {
                      updatePayload.readyPlayers = admin.firestore.FieldValue.arrayRemove(botToEvictId);
                  } else {
                      updatePayload.emptySeats = admin.firestore.FieldValue.increment(-1);
                  }

                  // Clear any previous ghost seat that had this user's ID
                  Object.keys(currentPlayers).forEach(k => {
                      if (currentPlayers[k]?.id === userId && parseInt(k) !== targetSeat) {
                          updatePayload[`players.${k}`] = admin.firestore.FieldValue.delete();
                      }
                  });

                  t.update(sessionsRef.doc(roomId), updatePayload);
                  return { success: true, seatIndex: targetSeat, evictedBotId: botToEvictId };
              });

              if (result.success) {
                  if (roomService) {
                      try {
                          let existingMeta = "";
                          try {
                              const p = await roomService.getParticipant(roomId, userId);
                              if (p) existingMeta = p.metadata;
                          } catch (e) {}
                          await roomService.updateParticipant(roomId, userId, existingMeta, { canPublish: true, canSubscribe: true, canPublishData: true });
                      } catch (e) { console.error("LiveKit un-mute failed:", e); }
                  }
                  if (result.evictedBotId) {
                      handleBotEvicted(result.evictedBotId, roomId);
                      io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: result.seatIndex, userId: result.evictedBotId });
                  }
                  io.to(roomId).emit("room_update_received", { type: 'TAKE_SEAT', seatIndex: result.seatIndex, player: playerInfo, userId });
                  evaluateRoomState(roomId, io, db, admin, processToggleReady); 
                  if (callback) callback({ success: true, roomId: roomId });
                  return;
              }
          }

          const newRoomId = 'IF' + Math.floor(1000000 + Math.random() * 9000000);
          const newRoomRef = db.collection('gameSessions').doc(newRoomId);

          await newRoomRef.set({
              id: newRoomId, status: 'pending', gameMode: gameMode, password: null, maxPlayers: 6, emptySeats: 5, playerUserIds: [userId], seatedPlayerUserIds: [userId], readyPlayers: [], isServerRallyActive: false,
              players: { '0': { id: userId, username, photoURL, ready: false } },
              hostUserId: userId, createdAt: admin.firestore.FieldValue.serverTimestamp()
          });

          scheduleBotJoin(newRoomId, io, db, admin, processToggleReady);
          evaluateRoomState(newRoomId, io, db, admin, processToggleReady);

          if (callback) callback({ success: true, roomId: newRoomId });
      } catch (error) {
          console.error("request_auto_match error:", error);
          if (callback) callback({ success: false, error: error.message || 'Matchmaking failed' });
      }
  });

  socket.on("action_take_seat", async (data, callback) => {
      let { roomId, seatIndex, player, userId } = data;
      if (!verifySocketIdentity(socket, userId)) {
          console.error(`Blocked unauthorized action_take_seat attempt by ${socket.user?.uid || 'unauth'}`);
          if (callback) callback({ success: false, error: 'Unauthorized' });
          return;
      }
      try {
          const sessionRef = db.collection("gameSessions").doc(roomId);
          const result = await db.runTransaction(async (t) => {
              const doc = await t.get(sessionRef);
              if (!doc.exists) return { success: false, error: 'Room not found' };
              const d = doc.data();

              if (d.status !== 'pending') return { success: false, error: 'Game is running' };

              const currentPlayers = d.players || {};
              const seatedIds = d.seatedPlayerUserIds || [];

              if (seatedIds.includes(userId)) {
                  const existingSeat = Object.keys(currentPlayers).find(key => currentPlayers[key]?.id === userId);
                  return { success: true, seatIndex: existingSeat };
              }
              
              let targetSeat = seatIndex;
              let botToEvictId = null;

              if (targetSeat !== null && targetSeat !== undefined) {
                  const occupant = currentPlayers[targetSeat];
                  if (occupant) {
                      if (occupant.id && isBot(occupant.id)) {
                          botToEvictId = occupant.id;
                      } else {
                          return { success: false, error: 'Seat taken' };
                      }
                  }
              } else {
                  for (let i = 0; i < d.maxPlayers; i++) {
                      if (!currentPlayers[i]) { targetSeat = i; break; }
                  }

                  if (targetSeat === null || targetSeat === undefined) {
                      for (let i = d.maxPlayers - 1; i >= 0; i--) {
                          const p = currentPlayers[i];
                          if (p && p.id && isBot(p.id)) {
                              targetSeat = i;
                              botToEvictId = p.id;
                              if (!p.ready) break;
                          }
                      }
                  }
              }

              if (targetSeat === null || targetSeat === undefined) return { success: false, error: 'Room full' };

              let newSeated = [...(d.seatedPlayerUserIds || [])];
              let newPlayersList = [...(d.playerUserIds || [])];

              if (botToEvictId) {
                  newSeated = newSeated.filter(id => id !== botToEvictId);
                  newPlayersList = newPlayersList.filter(id => id !== botToEvictId);
              }
              if (!newSeated.includes(userId)) newSeated.push(userId);
              newSeated = [...new Set(newSeated)].slice(0, d.maxPlayers || 6);
              if (!newPlayersList.includes(userId)) newPlayersList.push(userId);

              const updatePayload = {
                  [`players.${targetSeat}`]: player,
                  seatedPlayerUserIds: newSeated,
                  playerUserIds: newPlayersList,
              };

              if (botToEvictId) {
                  updatePayload.readyPlayers = admin.firestore.FieldValue.arrayRemove(botToEvictId);
              } else {
                  updatePayload.emptySeats = admin.firestore.FieldValue.increment(-1);
              }

              Object.keys(currentPlayers).forEach(k => {
                  if (currentPlayers[k]?.id === userId && parseInt(k) !== targetSeat) {
                      updatePayload[`players.${k}`] = admin.firestore.FieldValue.delete();
                  }
              });

              t.update(sessionRef, updatePayload);

              return { success: true, seatIndex: targetSeat, evictedBotId: botToEvictId };
          });

          if (result && result.success) {
              if (result.evictedBotId) {
                  handleBotEvicted(result.evictedBotId, roomId);
                  io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: result.seatIndex, userId: result.evictedBotId });
              }

              io.to(roomId).emit("room_update_received", { type: 'TAKE_SEAT', seatIndex: result.seatIndex, player, userId });

              scheduleBotJoin(roomId, io, db, admin, processToggleReady);
              evaluateRoomState(roomId, io, db, admin, processToggleReady);

              if (roomService) {
                  try {
                      let existingMeta = "";
                      try {
                          const p = await roomService.getParticipant(roomId, userId);
                          if (p) existingMeta = p.metadata;
                      } catch (e) {}
                      await roomService.updateParticipant(roomId, userId, existingMeta, { canPublish: true, canSubscribe: true, canPublishData: true });
                  } catch (e) { console.error("LiveKit un-mute failed:", e); }
              }
          }
          if (callback) callback(result);
      } catch (err) { if (callback) callback({ success: false }); }
  });

  socket.on("action_kick", async (data) => {
      const { roomId, seatIndex, userId } = data;
      try {
          const sessionRef = db.collection("gameSessions").doc(roomId);
          await db.runTransaction(async (t) => {
              const doc = await t.get(sessionRef);
              if (!doc.exists) return;
              const d = doc.data();
              if (d.status !== 'pending') return;
              if (d.isServerRallyActive) return;

              // 🛑 STRICT SECURITY: Only the Room Host can kick players out of seats or the room!
              if (!verifySocketIdentity(socket, d.hostUserId)) {
                  console.warn(`[Security] Unauthorized action_kick attempt by ${socket.user?.uid || 'unauth'} in room ${roomId}`);
                  return;
              }

              const updates = {
                  playerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  readyPlayers: admin.firestore.FieldValue.arrayRemove(userId)
              };
              if (seatIndex !== null) {
                  updates[`players.${seatIndex}`] = admin.firestore.FieldValue.delete();
                  updates.emptySeats = admin.firestore.FieldValue.increment(1);
              }
              t.update(sessionRef, updates);
              activeGameRoomPlayers.get(roomId)?.delete(userId);
              lastEnteredGameRoomTimes.delete(`${roomId}_${userId}`);
              io.to(roomId).emit("room_update_received", { type: 'KICK', seatIndex, userId });
          });

          if (roomService) {
              try {
                  let existingMeta = "";
                  try {
                      const p = await roomService.getParticipant(roomId, userId);
                      if (p) existingMeta = p.metadata;
                  } catch (e) {}
                  await roomService.updateParticipant(roomId, userId, existingMeta, { canPublish: false, canSubscribe: true, canPublishData: true });
              } catch (e) {}
          }
          handleBotKickOrExit(userId, roomId, io, db, admin, processToggleReady);
          checkAndEvacuateBots(roomId, io, db, admin);
          evaluateRoomState(roomId, io, db, admin, processToggleReady);

      } catch (err) { }
  });

  socket.on("action_lift_up", async (data) => {
      const { roomId, seatIndex, userId } = data;
      try {
          const sessionRef = db.collection("gameSessions").doc(roomId);
          await db.runTransaction(async (t) => {
              const doc = await t.get(sessionRef);
              if (!doc.exists) return;
              const d = doc.data();
              if (d.status !== 'pending') return;
              if (d.isServerRallyActive) return;

              // 🛑 STRICT SECURITY: Only the Room Host or the seated player themselves can lift up from a seat!
              if (!verifySocketIdentity(socket, d.hostUserId) && !verifySocketIdentity(socket, userId)) {
                  console.warn(`[Security] Unauthorized action_lift_up attempt by ${socket.user?.uid || 'unauth'} against ${userId} in room ${roomId}`);
                  return;
              }

              const updates = {
                  seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  readyPlayers: admin.firestore.FieldValue.arrayRemove(userId),
                  playerUserIds: admin.firestore.FieldValue.arrayUnion(userId) 
              };
              if (seatIndex !== null) {
                  updates[`players.${seatIndex}`] = admin.firestore.FieldValue.delete();
                  updates.emptySeats = admin.firestore.FieldValue.increment(1);
              }
              t.update(sessionRef, updates);
              io.to(roomId).emit("room_update_received", { type: 'LIFT_UP', seatIndex, userId });
          });
          if (roomService) {
              try {
                  let existingMeta = "";
                  try {
                      const p = await roomService.getParticipant(roomId, userId);
                      if (p) existingMeta = p.metadata;
                  } catch (e) {}
                  await roomService.updateParticipant(roomId, userId, existingMeta, { canPublish: false, canSubscribe: true, canPublishData: true });
              } catch (e) {}
          }
          checkAndEvacuateBots(roomId, io, db, admin);
          await handleBotLiftUp(userId, roomId, io, db, admin, processToggleReady);
          evaluateRoomState(roomId, io, db, admin, processToggleReady);
      } catch (err) { }
  });

  socket.on("action_spectate", async (data, callback) => {
      const { roomId, seatIndex, userId } = data;
      if (!verifySocketIdentity(socket, userId)) {
          console.error(`Blocked unauthorized action_spectate attempt by ${socket.user?.uid || 'unauth'}`);
          if (callback) callback({ success: false });
          return;
      }
      io.to(roomId).emit("room_update_received", { type: 'SPECTATE', seatIndex, userId });
      try {
          const sessionRef = db.collection("gameSessions").doc(roomId);
          await db.runTransaction(async (t) => {
              const doc = await t.get(sessionRef);
              if (!doc.exists) return;
              const d = doc.data();
              if (d.status !== 'pending' && seatIndex !== null) return; 

              const updates = {
                  seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  readyPlayers: admin.firestore.FieldValue.arrayRemove(userId),
                  playerUserIds: admin.firestore.FieldValue.arrayUnion(userId) 
              };
              if (seatIndex !== null) {
                  updates[`players.${seatIndex}`] = admin.firestore.FieldValue.delete();
                  updates.emptySeats = admin.firestore.FieldValue.increment(1);
              }
              t.update(sessionRef, updates);
          });
          if (roomService) {
              try {
                  let existingMeta = "";
                  try {
                      const p = await roomService.getParticipant(roomId, userId);
                      if (p) existingMeta = p.metadata;
                  } catch (e) {}
                  await roomService.updateParticipant(roomId, userId, existingMeta, { canPublish: false, canSubscribe: true, canPublishData: true });
              } catch (e) {}
          }
          checkAndEvacuateBots(roomId, io, db, admin);
          evaluateRoomState(roomId, io, db, admin, processToggleReady);
          if (callback) callback({ success: true });
      } catch (err) { if (callback) callback({ success: false }); }
  });

  socket.on("action_skip_turn", async (data, callback) => {
      const { roomId, gameId, userId, nextIndex } = data;
      if (!verifySocketIdentity(socket, userId)) {
          console.error(`Blocked unauthorized action_skip_turn attempt by ${socket.user?.uid || 'unauth'}`);
          return;
      }
      io.to(roomId).emit("game_update_received", { type: 'SKIP_TURN', userId, nextIndex });
      try {
          const gameRef = db.collection("gameSessions").doc(roomId).collection("games").doc(String(gameId));
          await gameRef.update({
              skipTurnOf: userId,
              skipTimestamp: admin.firestore.FieldValue.serverTimestamp()
          });
      } catch (err) {}
  });

  socket.on("action_exit_room", async (data) => {
      const { roomId, userId, username, seatIndex, isPlaying, isEliminated, isInCooldown } = data;
      
      // 🛑 STRICT SECURITY: Prevent cheaters from draining other players' coins via exit spam
      if (socket.user && socket.user.uid && userId !== socket.user.uid) {
          console.error(`Blocked spoofed exit attempt! Socket ${socket.user.uid} tried to exit as ${userId}`);
          return;
      } else if (!socket.user && socketUserMap.get(socket.id)?.userId && socketUserMap.get(socket.id)?.userId !== userId) {
          console.error(`Blocked spoofed exit attempt from unauthenticated socket ${socket.id}`);
          return;
      }

      try {
          const sessionRef = db.collection("gameSessions").doc(roomId);
          let actualSeatIndex = seatIndex;

          await db.runTransaction(async (t) => {
              const doc = await t.get(sessionRef);
              if (!doc.exists) return;
              const d = doc.data();
              const currentPlayers = d.players || {};

              const foundSeat = Object.keys(currentPlayers).find(k => currentPlayers[k]?.id === userId);
              if (foundSeat !== undefined) {
                  actualSeatIndex = parseInt(foundSeat);
              }

              const updates = {
                  playerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  seatedPlayerUserIds: admin.firestore.FieldValue.arrayRemove(userId),
                  readyPlayers: admin.firestore.FieldValue.arrayRemove(userId)
              };

              const userWasSeated = (d.seatedPlayerUserIds || []).includes(userId) || (actualSeatIndex !== null && actualSeatIndex !== undefined);

              if (userWasSeated) {
                  updates.emptySeats = admin.firestore.FieldValue.increment(1);
                  if (d.status === 'playing' && actualSeatIndex !== null && actualSeatIndex !== undefined) {
                      updates[`players.${actualSeatIndex}.quit`] = true;
                  } else {
                      Object.keys(currentPlayers).forEach(k => {
                          if (currentPlayers[k]?.id === userId) {
                              updates[`players.${k}`] = admin.firestore.FieldValue.delete();
                          }
                      });
                  }
              }
              t.update(sessionRef, updates);
          });

          const broadcastSeat = actualSeatIndex !== null && actualSeatIndex !== undefined ? actualSeatIndex : seatIndex;
          io.to(roomId).emit("room_update_received", { type: 'EXIT', seatIndex: broadcastSeat, userId, isPlaying });

          if (isPlaying) {
              try {
                  const sDoc = await sessionRef.get();
                  const cNum = sDoc.data()?.currentGameNumber;
                  if (cNum) {
                      const gameRef = sessionRef.collection("games").doc(String(cNum));
                      const gameDoc = await gameRef.get();
                      if (gameDoc.exists) {
                          const gData = gameDoc.data();
                          const currentSpeaker = (gData.turnOrder || [])[gData.currentPlayerIndex || 0];
                          if (currentSpeaker === userId && (gData.status === 'describing' || gData.status === 'pk_describing')) {
                              await gameRef.update({
                                  skipTurnOf: userId,
                                  skipTimestamp: admin.firestore.FieldValue.serverTimestamp()
                              });
                          }
                      }
                  }
              } catch (e) {
                  console.error("Error auto-skipping quitting speaker:", e);
              }
          }

          if (isPlaying && !isInCooldown && seatIndex !== null && !isEliminated) {
              const userProfileRef = db.collection("userProfiles").doc(userId);
              await db.runTransaction(async (t) => {
                  const pDoc = await t.get(userProfileRef);
                  if (pDoc.exists) {
                      const currentCoins = pDoc.data().coins || 0;
                      t.update(userProfileRef, { coins: Math.max(0, currentCoins - 50) });
                  }
              });
          }

          activeGameRoomPlayers.get(roomId)?.delete(userId);
          lastEnteredGameRoomTimes.delete(`${roomId}_${userId}`);

          io.to(roomId).emit("receive_message", {
              id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
              roomId,
              senderUserId: 'system',
              messageText: `🔔 ${username || 'A player'} has left the room.`,
              sentAt: Date.now(),
              isSystem: true
          });

          checkAndEvacuateBots(roomId, io, db, admin);
          evaluateRoomState(roomId, io, db, admin, processToggleReady);

      } catch (err) { }
  });

  socket.on("toggle_ready", async (data) => {
    const { roomCode, userId, isReady } = data;
    if (!verifySocketIdentity(socket, userId)) {
        console.error(`Blocked unauthorized toggle_ready attempt by ${socket.user?.uid || 'unauth'}`);
        return;
    }
    await processToggleReady(roomCode, userId, isReady, io, db, admin);
    evaluateRoomState(roomCode, io, db, admin, processToggleReady);
  });

  socket.on("room_update", (data) => { if ((socket.user || socketUserMap.has(socket.id)) && data?.roomId && socket.rooms.has(data.roomId)) socket.to(data.roomId).emit("room_update_received", data); });
  socket.on("send_message", (data) => { if ((socket.user || socketUserMap.has(socket.id)) && data?.roomId && socket.rooms.has(data.roomId)) socket.to(data.roomId).emit("receive_message", data); });
  socket.on("send_emoji", (data) => { if ((socket.user || socketUserMap.has(socket.id)) && data?.roomId && socket.rooms.has(data.roomId)) io.to(data.roomId).emit("receive_emoji", data); });
  socket.on("game_action", (data) => { if ((socket.user || socketUserMap.has(socket.id)) && data?.roomId && socket.rooms.has(data.roomId)) socket.to(data.roomId).emit("game_action_received", data); });

  socket.on("send_gift", async (data) => {
      try {
          // 🛑 STRICT SECURITY: Prevent cheaters from spoofing senderId to steal coins from rich players
          if (socket.user && socket.user.uid && data.senderId !== socket.user.uid) {
              console.error(`Blocked gift spoof attempt! Socket ${socket.user.uid} tried to send as ${data.senderId}`);
              return;
          } else if (!socket.user && socketUserMap.get(socket.id)?.userId && socketUserMap.get(socket.id)?.userId !== data.senderId) {
              console.error(`Blocked gift spoof attempt from unauthenticated socket ${socket.id}`);
              return;
          }

          const giftId = data.baseGiftId || data.id;

          const verifiedGift = SERVER_GIFTS.find(g => g.id === giftId);
          if (!verifiedGift) {
              console.error(`Blocked invalid gift transaction. Unknown Gift ID: ${giftId}`);
              return; 
          }

          const verifiedData = { 
              ...data, 
              price: verifiedGift.price, 
              name: verifiedGift.name, 
              baseGiftId: verifiedGift.id,
              type: verifiedGift.type || data.type || 'standard',
              comboId: data.comboId,
              comboCount: data.comboCount || 1,
              isPackageGift: data.isPackageGift === true,
              _socketId: socket.id
          };

          if (data.senderId && data.targetId && verifiedGift.price && data.roomId) {
              giftQueue.push(verifiedData);
              processGiftQueue(io); 
          }
      } catch (err) { 
          console.error("Send Gift Socket Error:", err); 
      }
  });

  registerVoiceRoomHandlers(io, socket, db, admin, voicePresence, processTimeExp, socketUserMap, roomService);
  registerGreedyGameHandlers(socket, db, admin);
  registerFruitGreedyGameHandlers(socket, db, admin);
  registerSuperSlotHandlers(socket, db, admin);
  registerBingoHandlers(io, socket, db, admin);
  registerTicTacToeHandlers(io, socket, db, admin);
  registerJakaroHandlers(io, socket, db, admin);
  registerLudoSocketHandlers(io, socket, db, admin);

});

initBots(db, io, admin, processToggleReady);

startGreedyGameLoop(io, db, admin);
startFruitGreedyGameLoop(io, db, admin);

// Start the heartbeat sweep to detect ghost players (app killed, network drop)
startHeartbeatSweep(io, db, admin, voicePresence, roomService);

// --- FIX 3: Admin API to invalidate RAM cache after manual Firestore edits ---
// Use this AFTER you manually delete ghost players from the database.
// POST /api/admin/invalidate-room-ram  { adminPassword: '7076', roomId: 'xxx' }
// POST /api/admin/invalidate-all-room-ram  { adminPassword: '7076' }
app.post('/api/admin/invalidate-room-ram', (req, res) => {
    const { adminPassword, roomId } = req.body;
    if (adminPassword !== '7076') return res.status(403).json({ error: 'Unauthorized' });
    if (!roomId) return res.status(400).json({ error: 'roomId is required' });
    const cleared = invalidateRoomRAM(roomId);
    res.json({ success: true, cleared, message: cleared ? `RAM cache cleared for room ${roomId}` : `Room ${roomId} was not in RAM cache` });
});

app.post('/api/admin/invalidate-all-room-ram', (req, res) => {
    const { adminPassword } = req.body;
    if (adminPassword !== '7076') return res.status(403).json({ error: 'Unauthorized' });
    const count = invalidateAllRoomRAM();
    res.json({ success: true, clearedCount: count, message: `Cleared ${count} rooms from RAM cache` });
});

// --- GLOBAL ADMIN BROADCAST DM ---
app.post('/api/admin/broadcast-dm', async (req, res) => {
    const { adminPassword, message } = req.body;
    
    if (adminPassword !== '7076') {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password' });
    }

    if (!message || message.trim() === '') {
        return res.status(400).json({ error: 'Message cannot be empty' });
    }

    try {
        const botId = 'official_bot';
        
        const botProfileRef = db.collection('userProfiles').doc(botId);
        await botProfileRef.set({
            uid: botId,
            username: 'official',
            photoURL: '/logo.png',
            isBot: true
        }, { merge: true });

        const usersSnapshot = await db.collection('userProfiles').get();
        const users = [];
        usersSnapshot.forEach(doc => {
            if (doc.id !== botId) {
                users.push(doc.id);
            }
        });

        const batchArray = [];
        let batch = db.batch();
        let operationCounter = 0;
        
        const timestamp = admin.firestore.FieldValue.serverTimestamp();

        for (const userId of users) {
            const dmId = [userId, botId].sort().join('_');
            
            const dmRef = db.collection('directMessages').doc(dmId);
            batch.set(dmRef, {
                participants: [userId, botId],
                lastMessageText: message,
                lastMessageSentAt: timestamp,
                lastMessageSenderId: botId,
                [`unreadCounts.${userId}`]: admin.firestore.FieldValue.increment(1)
            }, { merge: true });
            operationCounter++;

            const messageRef = dmRef.collection('messages').doc();
            batch.set(messageRef, {
                senderId: botId,
                text: message,
                sentAt: timestamp,
                type: 'text'
            });
            operationCounter++;

            if (operationCounter > 400) {
                batchArray.push(batch.commit());
                batch = db.batch();
                operationCounter = 0;
            }
        }
        
        if (operationCounter > 0) {
            batchArray.push(batch.commit());
        }

        await Promise.all(batchArray);
        
        res.json({ success: true, message: `Successfully broadcasted DM to ${users.length} users.` });
    } catch (error) {
        console.error('Broadcast DM Error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- GLOBAL ADMIN BAN USER ---
app.post('/api/admin/ban-user', async (req, res) => {
    const { adminPassword, banType, banValue, action = 'ban' } = req.body;
    
    if (adminPassword !== '7076') {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password' });
    }

    if (!banType || !banValue || banValue.trim() === '') {
        return res.status(400).json({ error: 'Missing banType or banValue' });
    }

    const isUnbanning = action === 'unban';

    try {
        let uidsToBan = [];
        const value = banValue.trim();

        if (banType === 'email') {
            try {
                const userRecord = await admin.auth().getUserByEmail(value);
                uidsToBan.push(userRecord.uid);
            } catch (err) {
                return res.status(404).json({ error: 'User not found with that Email' });
            }
        } else if (banType === 'phone') {
            try {
                const userRecord = await admin.auth().getUserByPhoneNumber(value);
                uidsToBan.push(userRecord.uid);
            } catch (err) {
                return res.status(404).json({ error: 'User not found with that Phone Number. Make sure to include country code.' });
            }
        } else if (banType === 'displayId') {
            const lookupDoc = await db.collection('displayIdToUid').doc(value).get();
            if (lookupDoc.exists) {
                uidsToBan.push(lookupDoc.data().uid);
            } else {
                const snapshot = await db.collection('userProfiles').where('displayId', '==', value).get();
                if (snapshot.empty) {
                    return res.status(404).json({ error: 'User not found with that Display ID' });
                }
                snapshot.forEach(doc => uidsToBan.push(doc.id));
            }
        } else if (banType === 'deviceId') {
            const snapshot = await db.collection('userProfiles').where('deviceId', '==', value).get();
            if (!snapshot.empty) {
                snapshot.forEach(doc => uidsToBan.push(doc.id));
            }
        } else {
            return res.status(400).json({ error: 'Invalid banType' });
        }

        if (uidsToBan.length === 0 && banType !== 'deviceId') {
            return res.status(404).json({ error: 'No matching user found.' });
        }

        let processCount = 0;
        for (const uid of uidsToBan) {
            let deviceIdToBan = null;
            const profileSnap = await db.collection('userProfiles').doc(uid).get();
            if (profileSnap.exists) {
                deviceIdToBan = profileSnap.data().deviceId;
            }

            await db.collection('userProfiles').doc(uid).set({
                isBanned: !isUnbanning
            }, { merge: true });

            try {
                await admin.auth().updateUser(uid, { disabled: !isUnbanning });
            } catch(e) {
                console.error(`Failed to update auth for ${uid}:`, e);
            }

            if (deviceIdToBan && banType === 'deviceId') {
                if (isUnbanning) {
                    await db.collection('bannedDevices').doc(deviceIdToBan).delete();
                } else {
                    await db.collection('bannedDevices').doc(deviceIdToBan).set({
                        bannedAt: admin.firestore.FieldValue.serverTimestamp()
                    });
                }
            }

            processCount++;
        }

        if (banType === 'deviceId' && value) {
            if (isUnbanning) {
                await db.collection('bannedDevices').doc(value).delete();
            } else {
                await db.collection('bannedDevices').doc(value).set({
                    bannedAt: admin.firestore.FieldValue.serverTimestamp()
                });
            }
            if (uidsToBan.length === 0) processCount = 1;
        }

        const actionText = isUnbanning ? 'unbanned' : 'banned';
        res.json({ success: true, message: `Successfully ${actionText} ${processCount} user(s).` });
    } catch (error) {
        console.error('Ban/Unban User Error:', error);
        res.status(500).json({ error: 'Internal server error while processing request.' });
    }
});

// --- MINI ADMIN DELETE MUSIC ---
app.post('/api/subadmin/delete-music', async (req, res) => {
    const { subadminPassword, songId } = req.body;
    
    if (subadminPassword !== '7076') {
        return res.status(403).json({ error: 'Unauthorized: Invalid sub-admin password' });
    }

    if (!songId) {
        return res.status(400).json({ error: 'Missing songId' });
    }

    try {
        await db.collection('global_music').doc(songId).delete();
        res.json({ success: true, message: 'Song deleted successfully.' });
    } catch (error) {
        console.error('Delete Music Error:', error);
        res.status(500).json({ error: 'Internal server error while processing request.' });
    }
});

// --- MINI ADMIN TEMP BAN ---
app.post('/api/subadmin/temp-ban', async (req, res) => {
    const { subadminPassword, displayId, durationDays } = req.body;
    
    if (subadminPassword !== '7076') {
        return res.status(403).json({ error: 'Unauthorized: Invalid sub-admin password' });
    }

    if (!displayId || !displayId.trim()) {
        return res.status(400).json({ error: 'Missing displayId' });
    }

    const days = parseInt(durationDays, 10);
    if (isNaN(days) || days < 1 || days > 3) {
        return res.status(400).json({ error: 'Duration must be between 1 and 3 days' });
    }

    try {
        let uidsToBan = [];
        const value = displayId.trim();

        const lookupDoc = await db.collection('displayIdToUid').doc(value).get();
        if (lookupDoc.exists) {
            uidsToBan.push(lookupDoc.data().uid);
        } else {
            const snapshot = await db.collection('userProfiles').where('displayId', '==', value).get();
            if (snapshot.empty) {
                return res.status(404).json({ error: 'User not found with that Display ID' });
            }
            snapshot.forEach(doc => uidsToBan.push(doc.id));
        }

        if (uidsToBan.length === 0) {
            return res.status(404).json({ error: 'No matching user found.' });
        }

        let processCount = 0;
        const bannedUntilTime = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

        for (const uid of uidsToBan) {
            await db.collection('userProfiles').doc(uid).set({
                bannedUntil: admin.firestore.Timestamp.fromDate(bannedUntilTime),
                isBanned: true
            }, { merge: true });
            
            try {
                await admin.auth().updateUser(uid, { disabled: true });
            } catch(e) {
                console.error(`Failed to disable auth for ${uid}:`, e);
            }
            
            processCount++;
        }

        res.json({ success: true, message: `Successfully temp-banned ${processCount} user(s) for ${days} day(s).` });
    } catch (error) {
        console.error('Temp Ban Error:', error);
        res.status(500).json({ error: 'Internal server error while processing request.' });
    }
});

server.listen(3001, () => {
    console.log("⚡ Master Server (API + Socket) running on port 3001!");
});

const gameStatesCache = new Map();

db.collectionGroup('games').onSnapshot((snapshot) => {
    snapshot.docChanges().forEach((change) => {
        const gameRef = change.doc.ref;
        const pathParts = gameRef.path.split('/');
        const sessionId = pathParts[1];
        const gameId = pathParts[3];
        const after = change.doc.data();
        const cacheKey = `${sessionId}_${gameId}`;

        if (change.type === 'added') {
            gameStatesCache.set(cacheKey, { status: after.status, skipTurnOf: after.skipTurnOf, currentPlayerIndex: after.currentPlayerIndex });
            return; 
        }

        if (change.type === 'modified') {
            const before = gameStatesCache.get(cacheKey) || {};
            gameStatesCache.set(cacheKey, { status: after.status, skipTurnOf: after.skipTurnOf, currentPlayerIndex: after.currentPlayerIndex });

            if (after.status === 'cooling_down' && before.status !== 'cooling_down') {
                
                // 1. Instantly release bots (marks them as 'quit: true' so avatars stay)
                releaseBotsFromRoom(sessionId, io, db, admin);
                stopRoomTimers(sessionId);
                
                // 2. Orchestrator waits 15s, then automatically clears the 'quit' slots
                runGameOrchestrator(before, after, gameRef, sessionId, gameId, db, io).then(() => {
                    // 3. After slots are fully cleared, schedule new bots to join
                    scheduleBotJoin(sessionId, io, db, admin, processToggleReady);
                    evaluateRoomState(sessionId, io, db, admin, processToggleReady);
                }).catch(err => {
                    console.error(`Orchestrator error in session ${sessionId}:`, err);
                });
                
            } else {
                runGameOrchestrator(before, after, gameRef, sessionId, gameId, db, io).catch(err => {
                    console.error(`Orchestrator error in session ${sessionId}:`, err);
                });
            }
        }

        if (change.type === 'removed') {
            gameStatesCache.delete(cacheKey);
        }
    });
});

const processedMessages = new Set();
const lastPushSentMap = new Map();
let isInitialLoad = true; 

db.collectionGroup('messages').onSnapshot((snapshot) => {
    if (isInitialLoad) {
        isInitialLoad = false;
        snapshot.docs.forEach(doc => processedMessages.add(doc.id));
        return; 
    }

    snapshot.docChanges().forEach(async (change) => {
        if (change.type === 'added') {
            const messageData = change.doc.data();
            const messageId = change.doc.id;

            if (processedMessages.has(messageId)) return;
            processedMessages.add(messageId);
            
            setTimeout(() => processedMessages.delete(messageId), 60000);

            const pathParts = change.doc.ref.path.split('/');
            
            if (pathParts[0] === 'directMessages') {
                if (!messageData.senderId || messageData.senderId === 'system') return;

                const dmId = pathParts[1];
                const participants = dmId.split('_'); 
                
                const receiverId = participants.find(id => id !== messageData.senderId);

                if (receiverId) {
                    try {
                        let isOnline = false;
                        for (const [socketId, userInfo] of socketUserMap.entries()) {
                            if (userInfo.userId === receiverId) {
                                isOnline = true;
                                break;
                            }
                        }

                        if (!isOnline) {
                            // 🛑 STRICT SECURITY: FCM Rate Limiter (3-second cooldown per user) to prevent push notification DoS
                            const now = Date.now();
                            const lastSent = lastPushSentMap.get(receiverId) || 0;
                            if (now - lastSent < 3000) {
                                console.log(`[Push Limiter] Throttling push notification to user ${receiverId} (last push sent ${now - lastSent}ms ago)`);
                                return;
                            }
                            lastPushSentMap.set(receiverId, now);
                            setTimeout(() => lastPushSentMap.delete(receiverId), 10000);

                            const receiverProfile = await db.collection('userProfiles').doc(receiverId).get();
                            const receiverData = receiverProfile.data();

                            if (receiverData && receiverData.fcmToken) {
                                const senderProfile = await db.collection('userProfiles').doc(messageData.senderId).get();
                                const senderName = senderProfile.data()?.username || 'Someone';

                                let bodyText = messageData.text;
                                if (messageData.type === 'voice') bodyText = '🎤 Sent a voice message';
                                if (messageData.type === 'image') bodyText = '📷 Sent an image';
                                if (messageData.type === 'video') bodyText = '🎥 Sent a video';
                                if (messageData.isViewOnce) bodyText = '🫣 Sent a view-once message';
                                if (messageData.type === 'gift') bodyText = `🎁 Sent you a ${messageData.giftName}`;
                                if (messageData.type === 'cp_proposal') bodyText = '💍 Sent you a CP Proposal';
                                if (messageData.type === 'cp_ring_gift') bodyText = '💍 Sent you a CP Ring Gift';

                                const payload = {
                                    token: receiverData.fcmToken,
                                    notification: {
                                        title: `New message from ${senderName}`,
                                        body: bodyText,
                                    },
                                    data: {
                                        route: `/chat?userId=${messageData.senderId}`
                                    },
                                    android: {
                                        priority: 'high',
                                        notification: {
                                            channelId: 'default_channel',
                                            sound: 'default'
                                        }
                                    }
                                };

                                await admin.messaging().send(payload);
                            }
                        }
                    } catch (error) {
                        console.error('Error processing push notification:', error);
                    }
                }
            }
        }
    });
});

// --- AUTO UNBAN CRON ---
// Checks every 60 seconds for users whose bannedUntil timestamp has expired
setInterval(async () => {
    try {
        const now = admin.firestore.Timestamp.now();
        const snapshot = await db.collection('userProfiles')
            .where('isBanned', '==', true)
            .where('bannedUntil', '<=', now)
            .get();

        if (snapshot.empty) return;

        for (const doc of snapshot.docs) {
            const uid = doc.id;
            await db.collection('userProfiles').doc(uid).update({
                isBanned: false,
                bannedUntil: admin.firestore.FieldValue.delete()
            });

            try {
                await admin.auth().updateUser(uid, { disabled: false });
                console.log(`Auto-unbanned user ${uid} (Temporary Ban Expired)`);
            } catch(e) {
                console.error(`Failed to un-disable auth for ${uid}:`, e);
            }
        }
    } catch (error) {
        console.error('Error in Auto-Unban cron job:', error);
    }
}, 60 * 1000);