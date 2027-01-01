import { db } from "../lib/db.js";

const avatars = Array.from({ length: 8 }, (_, i) => `/doctors/doc-${i + 1}.svg`);
const doctors = db.collection("doctors");

const list = await doctors.find().sort({ createdAt: 1 }).toArray();

for (const [i, doctor] of list.entries()) {
  // ডাক্তার নিজে আসল ছবির link দিলে সেটি অক্ষত থাকে
  if (doctor.image && !doctor.image.startsWith("/doctors/")) {
    console.log(`${doctor.name}: keeps own photo`);
    continue;
  }
  const image = avatars[i % avatars.length];
  await doctors.updateOne({ _id: doctor._id }, { $set: { image } });
  console.log(`${doctor.name}: ${image}`);
}

process.exit(0);