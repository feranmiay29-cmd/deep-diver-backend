const crypto = require("crypto");
const admin = require("firebase-admin");

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: `https://${serviceAccount.project_id}https://firebaseio.com`
  });
}

// Weights add up to 10,000 (100.00%)
const SLICES = [
  { name: "50 Coins", type: "coins", amount: 50, weight: 3000 },         // 30.00%
  { name: "150 Coins", type: "coins", amount: 150, weight: 2500 },       // 25.00%
  { name: "Extra Oxygen", type: "oxygen", amount: 1, weight: 2000 },     // 20.00%
  { name: "2x Coin Booster", type: "booster", amount: 1, weight: 1500 }, // 15.00%
  { name: "500 Coins", type: "coins", amount: 500, weight: 900 },        //  9.00%
  { name: "50-Star Gift", type: "gift", stars: 50, weight: 80 },         //  0.80% (~1 in 125 spins)
  { name: "100-Star Gift", type: "gift", stars: 100, weight: 15 },       //  0.15% (~1 in 667 spins)
  { name: "200-Star Gift", type: "gift", stars: 200, weight: 5 }         //  0.05% (~1 in 2,000 spins)
];

function verifyTelegramWebAppData(initData, botToken) {
  const urlParams = new URLSearchParams(initData);
  const hash = urlParams.get("hash");
  urlParams.delete("hash");
  const dataCheckString = Array.from(urlParams.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const calculatedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  if (calculatedHash !== hash) return null;
  return JSON.parse(urlParams.get("user"));
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const { initData, spinType } = req.body;
    const user = verifyTelegramWebAppData(initData, process.env.BOT_TOKEN);
    if (!user) return res.status(401).json({ error: "Invalid Telegram session" });

    const db = admin.database();
    const userRef = db.ref(`users/${user.id}`);
    const snap = await userRef.once("value");
    const userData = snap.val() || {};
    const now = Date.now();

    // Enforce 60-second cooldown between spins
    if (userData.lastSpinAt && now - userData.lastSpinAt < 60000) {
      return res.status(429).json({ error: "Wait 60 seconds between spins" });
    }

    // Check Free Daily Spin (24h) vs Ad Spin
    if (spinType === "free") {
      if (userData.lastFreeSpin && now - userData.lastFreeSpin < 86400000) {
        return res.status(400).json({ error: "Daily free spin already used" });
      }
    }

    // Roll weighted random prize
    const totalWeight = SLICES.reduce((sum, s) => sum + s.weight, 0);
    let roll = Math.floor(Math.random() * totalWeight);
    let sliceIndex = 0;
    for (let i = 0; i < SLICES.length; i++) {
      if (roll < SLICES[i].weight) {
        sliceIndex = i;
        break;
      }
      roll -= SLICES[i].weight;
    }

    const prize = SLICES[sliceIndex];
    const updates = { lastSpinAt: now };
    if (spinType === "free") updates.lastFreeSpin = now;

    if (prize.type === "coins") {
      updates.coins = (userData.coins || 0) + prize.amount;
    } else if (prize.type === "gift") {
      // Save gift win & alert admin on Telegram
      await db.ref("gift_winners").push({
        userId: user.id,
        username: user.username || user.first_name || "Diver",
        prize: prize.name,
        stars: prize.stars,
        status: "pending",
        wonAt: now
      });
      await fetch(`https://telegram.org{process.env.BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: process.env.ADMIN_CHAT_ID,
          text: `🎉 GIFT WINNER!\nUser: @${user.username || user.id} (${user.id})\nPrize: ${prize.name}`
        })
      });
    }

    await userRef.update(updates);
    return res.status(200).json({ sliceIndex, prize: prize.name });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
