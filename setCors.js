const admin = require("firebase-admin");
const serviceAccount = require("./serviceAccountKey.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  storageBucket: "studio-1902582860-38699.firebasestorage.app"
});

const bucket = admin.storage().bucket();
bucket.setCorsConfiguration([{
  origin: ["*"],
  method: ["GET", "HEAD"],
  maxAgeSeconds: 3600
}]).then(() => {
  console.log("Successfully updated CORS rules for Firebase Storage bucket!");
  process.exit(0);
}).catch(err => {
  console.error("Failed to update CORS:", err);
  process.exit(1);
});
