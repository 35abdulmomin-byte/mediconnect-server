import { db } from "../lib/db.js";

const specialties = [
  { name: "Cardiology", icon: "🫀", description: "Heart and blood vessel care" },
  { name: "Dermatology", icon: "🧴", description: "Skin, hair and nail conditions" },
  { name: "Pediatrics", icon: "🧸", description: "Healthcare for babies and children" },
  { name: "Orthopedics", icon: "🦴", description: "Bones, joints and muscles" },
  { name: "Neurology", icon: "🧠", description: "Brain, spine and nerve conditions" },
  { name: "Gynecology", icon: "🌸", description: "Women's health and pregnancy care" },
  { name: "Dentistry", icon: "🦷", description: "Teeth and oral health" },
  { name: "General Medicine", icon: "🩺", description: "Everyday illness and health checkups" },
];

for (const item of specialties) {
  const result = await db.collection("specialties").updateOne(
    { name: item.name },
    { $setOnInsert: { ...item, createdAt: new Date() } },
    { upsert: true }
  );
  console.log(`${item.name}: ${result.upsertedCount ? "added" : "already exists"}`);
}

process.exit(0);