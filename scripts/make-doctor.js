import { db } from "../lib/db.js";

const [email, specialtyName = "Cardiology"] = process.argv.slice(2);
if (!email) {
  console.log("Usage: node scripts/make-doctor.js <email> [specialty]");
  process.exit(1);
}

const user = await db.collection("user").findOne({ email: email.toLowerCase() });
if (!user) {
  console.log("No user found with that email. Register first.");
  process.exit(1);
}

const specialty = await db.collection("specialties").findOne({ name: specialtyName });
if (!specialty) {
  console.log(`Specialty "${specialtyName}" not found. Run scripts/seed-specialties.js first.`);
  process.exit(1);
}

await db.collection("user").updateOne({ _id: user._id }, { $set: { role: "doctor" } });

await db.collection("doctors").updateOne(
  { userId: String(user._id) },
  {
    $set: {
      name: user.name,
      image: user.image || "",
      specialtyId: String(specialty._id),
      specialtyName: specialty.name,
      qualifications: "MBBS, MD",
      experienceYears: 8,
      fee: 800,
      bio: `Experienced ${specialty.name.toLowerCase()} specialist who listens carefully and explains every step of your care.`,
      chamberAddress: "Green Road, Dhanmondi, Dhaka",
      availableDays: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"],
      startTime: "10:00",
      endTime: "13:00",
      slotMinutes: 20,
      status: "approved",
      updatedAt: new Date(),
    },
    $setOnInsert: { userId: String(user._id), createdAt: new Date() },
  },
  { upsert: true }
);

console.log(`${user.name} is now an approved ${specialty.name} doctor.`);
process.exit(0);