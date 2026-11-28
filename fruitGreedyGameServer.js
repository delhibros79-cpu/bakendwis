const { recordDailyTaskProgress } = require('./dailyTaskHelper');

const SLICES = [
    { id: 1, type: 'apple', label: '🍎', color: '#ff3b30', angle: 0 },
    { id: 2, type: 'lemon', label: '🍋', color: '#ffcc00', angle: 45 },
    { id: 3, type: 'strawberry', label: '🍓', color: '#ff2d55', angle: 90 },
    { id: 4, type: 'mango', label: '🥭', color: '#ff9500', angle: 135 },
    { id: 5, type: 'fish', label: '🐟', color: '#5ac8fa', angle: 180 },
    { id: 6, type: 'burger', label: '🍔', color: '#a2845e', angle: 225 },
    { id: 7, type: 'pizza', label: '🍕', color: '#ffcc5c', angle: 270 },
    { id: 8, type: 'chicken', label: '🍗', color: '#8b4513', angle: 315 },
];

const MULTIPLIERS = {
    chicken: 45, pizza: 25, burger: 15, fish: 10,
    apple: 5, lemon: 5, strawberry: 5, mango: 5
};

let fruitGreedyGameState = 'betting';
let timeLeft = 15;
let winningSlice = null;
let roundBets = [];
let recentResults = ['apple', 'strawberry', 'lemon', 'mango'];

function startFruitGreedyGameLoop(io, db, admin) {
    console.log("⚡ Starting Global Fruit Greedy Game Loop");
    setInterval(() => {
        if (fruitGreedyGameState === 'betting') {
            timeLeft--;
            io.emit('fruit_greedy_game_tick', { timeLeft, gameState: fruitGreedyGameState });
            
            if (timeLeft <= 0) {
                fruitGreedyGameState = 'spinning';
                
                // --- HOUSE EDGE & PROFIT CONTROL LOGIC ---
                winningSlice = pickWinningSlice(roundBets);
                
                io.emit('fruit_greedy_game_spin', { winningSlice, gameState: fruitGreedyGameState });
                
                // Spin animation duration is 5s
                setTimeout(() => {
                    fruitGreedyGameState = 'result';
                    recentResults = [winningSlice.type, ...recentResults].slice(0, 8);
                    
                    io.emit('fruit_greedy_game_result', { winningSlice, recentResults, gameState: fruitGreedyGameState });
                    
                    // Process payouts!
                    processPayouts(db, admin, winningSlice.type);
                    
                    // Result shows for 5s
                    setTimeout(() => {
                        fruitGreedyGameState = 'betting';
                        timeLeft = 15;
                        roundBets = []; // Reset bets for new round
                        winningSlice = null;
                        
                        io.emit('fruit_greedy_game_state', { gameState: fruitGreedyGameState, timeLeft, recentResults });
                    }, 5000);
                    
                }, 5000);
            }
        }
    }, 1000);
}

function pickWinningSlice(currentBets) {
    let totalBetPool = 0;
    const payouts = { chicken: 0, pizza: 0, burger: 0, fish: 0, apple: 0, lemon: 0, strawberry: 0, mango: 0 };

    for (const bet of currentBets) {
        totalBetPool += bet.amount;
        if (payouts[bet.type] !== undefined) {
            payouts[bet.type] += (bet.amount * MULTIPLIERS[bet.type]);
        }
    }

    let chosenType = null;

    // Rule 1: High Stakes / House Edge Protection (If total pool > 5000)
    // Pick randomly among the types that have the lowest payout so outcome is unpredictable
    if (totalBetPool > 5000) {
        let lowestAmount = Infinity;
        for (const type of Object.keys(payouts)) {
            if (payouts[type] < lowestAmount) {
                lowestAmount = payouts[type];
            }
        }
        
        // Find ALL items tied for lowest payout and pick randomly among them
        const tiedLowestTypes = Object.keys(payouts).filter(type => payouts[type] === lowestAmount);
        chosenType = tiedLowestTypes[Math.floor(Math.random() * tiedLowestTypes.length)];
    } 
    // Rule 2: Balanced Normal Play (~90% RTP across all food items, 10% House Edge)
    else {
        const rand = Math.random();
        if (rand < 0.1985) chosenType = 'apple';          // 19.85% (pays 5x)
        else if (rand < 0.3970) chosenType = 'lemon';      // 19.85% (pays 5x)
        else if (rand < 0.5955) chosenType = 'strawberry'; // 19.85% (pays 5x)
        else if (rand < 0.7940) chosenType = 'mango';      // 19.85% (pays 5x)
        else if (rand < 0.8840) chosenType = 'fish';       // 9.00%  (pays 10x) -> 90% RTP
        else if (rand < 0.9440) chosenType = 'burger';     // 6.00%  (pays 15x) -> 90% RTP
        else if (rand < 0.9800) chosenType = 'pizza';      // 3.60%  (pays 25x) -> 90% RTP
        else chosenType = 'chicken';                       // 2.00%  (pays 45x) -> 90% RTP
    }

    const possibleSlices = SLICES.filter(s => s.type === chosenType);
    return possibleSlices[Math.floor(Math.random() * possibleSlices.length)];
}

async function processPayouts(db, admin, winningType) {
    if (roundBets.length === 0) return;
    
    // Group winning bets by user
    const userWinnings = {};
    for (const bet of roundBets) {
        if (bet.type === winningType) {
            const multiplier = MULTIPLIERS[winningType];
            const winAmount = bet.amount * multiplier;
            if (!userWinnings[bet.userId]) userWinnings[bet.userId] = 0;
            userWinnings[bet.userId] += winAmount;
        }
    }
    
    // Execute payouts directly to Firebase
    for (const [userId, amount] of Object.entries(userWinnings)) {
        try {
            const userRef = db.collection('userProfiles').doc(userId);
            await userRef.update({
                coins: admin.firestore.FieldValue.increment(amount)
            });
            console.log(`[FruitGreedyGame] Paid ${amount} coins to user ${userId}`);
        } catch (e) {
            console.error(`[FruitGreedyGame] Error paying out user ${userId}:`, e);
        }
    }
}

function registerFruitGreedyGameHandlers(socket, db, admin) {
    // Client wants to know current game state when opening sheet
    socket.on('get_fruit_greedy_game_state', () => {
        socket.emit('fruit_greedy_game_state', {
            gameState: fruitGreedyGameState,
            timeLeft: timeLeft,
            recentResults: recentResults,
            winningSlice: winningSlice
        });
    });

    // Client places a bet
    socket.on('fruit_greedy_place_bet', async (data) => {
        const { userId, type, amount } = data;
        
        if (fruitGreedyGameState !== 'betting') {
            socket.emit('fruit_greedy_bet_error', { message: 'Betting is closed for this round!' });
            return;
        }
        
        if (!userId || !type || typeof amount !== 'number' || isNaN(amount) || amount <= 0 || !Number.isInteger(amount)) {
            socket.emit('fruit_greedy_bet_error', { message: 'Invalid bet parameters.' });
            return;
        }

        if (!MULTIPLIERS[type]) {
            socket.emit('fruit_greedy_bet_error', { message: 'Invalid bet type!' });
            return;
        }

        // Verify socket identity
        if (socket.user && socket.user.uid && socket.user.uid !== userId) {
            socket.emit('fruit_greedy_bet_error', { message: 'Unauthorized bet attempt.' });
            return;
        }
        if (socket.userId && socket.userId !== userId) {
            socket.emit('fruit_greedy_bet_error', { message: 'Unauthorized bet attempt.' });
            return;
        }
        if (!socket.userId) {
            socket.userId = userId;
        }
        
        try {
            const userRef = db.collection('userProfiles').doc(userId);
            
            // Deduct securely in a transaction and check if new player
            let isNewPlayer = false;
            await db.runTransaction(async (transaction) => {
                const userDoc = await transaction.get(userRef);
                if (!userDoc.exists) throw new Error("User does not exist");
                
                const userData = userDoc.data();
                const currentCoins = userData.coins || 0;
                
                // Flag as new player if they haven't won fruit greedy game before
                if (!userData.hasPlayedFruitGreedy) {
                    isNewPlayer = true;
                    transaction.update(userRef, { hasPlayedFruitGreedy: true });
                }

                if (currentCoins < amount) {
                    throw new Error("Insufficient coins");
                }
                
                transaction.update(userRef, {
                    coins: admin.firestore.FieldValue.increment(-amount)
                });
            });
            
            // Record bet
            roundBets.push({ userId, type, amount, isNewPlayer });
            
            // Send success acknowledgement to THIS specific user only
            socket.emit('fruit_greedy_bet_success', { type, amount });

            recordDailyTaskProgress(db, admin, userId, 'fruitGreedyGames', 1, { maxCap: 1 })
                .catch(err => console.error('[DailyTasks] Fruit Greedy task progress error:', err));
            
        } catch (e) {
            console.error(`[FruitGreedyGame] Error placing bet for user ${userId}:`, e);
            socket.emit('fruit_greedy_bet_error', { message: e.message });
        }
    });
}

module.exports = { startFruitGreedyGameLoop, registerFruitGreedyGameHandlers };
