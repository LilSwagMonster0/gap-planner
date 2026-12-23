import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

// Sample gap-year itinerary. This is placeholder demo data — swap it for your
// own trip, or just start from an empty DB and build the plan in-app via the
// Compass chat. All dates/notes are illustrative and editable in the UI.
async function main() {
  // Wipe existing seed if present.
  await prisma.message.deleteMany();
  await prisma.chatSession.deleteMany();
  await prisma.task.deleteMany();
  await prisma.edge.deleteMany();
  await prisma.location.deleteMany();
  await prisma.trip.deleteMany();
  await prisma.memory.deleteMany();

  const trip = await prisma.trip.create({
    data: {
      name: "Gap Year 2026–27",
      startDate: new Date("2026-08-01"),
      endDate:   new Date("2027-08-15"),
      budgetUsd: 12000,
      notes:
        "Sample round-the-world gap year. Budget-traveler style: Workaway/Worldpackers hosts, hostels, overland transit where it's reasonable.",
    },
  });

  const legs: Array<{
    name: string;
    countryCode: string;
    lat: number;
    lng: number;
    arrivalDate: string;
    departureDate: string;
    description: string;
  }> = [
    {
      name: "Brazil",
      countryCode: "BR",
      lat: -8.0,
      lng: -38.0,
      arrivalDate: "2026-08-15",
      departureDate: "2026-10-01",
      description:
        "Start north (Salvador / Recife area), work down the coast by bus. A few days in the Amazon (Manaus). Long stretch in Rio. Yellow fever shot before entry.",
    },
    {
      name: "Patagonia (El Chaltén / Argentine side)",
      countryCode: "AR",
      lat: -49.33,
      lng: -73.0,
      arrivalDate: "2026-10-04",
      departureDate: "2026-10-18",
      description:
        "El Chaltén = Fitz Roy. Day hikes (Laguna de los Tres, Cerro Torre lookout). Lighter pack than the Torres del Paine W trek.",
    },
    {
      name: "Morocco",
      countryCode: "MA",
      lat: 31.79,
      lng: -7.09,
      arrivalDate: "2026-10-22",
      departureDate: "2026-11-15",
      description:
        "Marrakech base, Atlas Mountains, Sahara overnight (Merzouga), Fes, Chefchaouen. Pleasant temps, pre-peak heat. Workaway hosts common.",
    },
    {
      name: "Egypt",
      countryCode: "EG",
      lat: 26.82,
      lng: 30.80,
      arrivalDate: "2026-11-17",
      departureDate: "2026-11-30",
      description:
        "Cairo + pyramids, Luxor + Valley of the Kings, optional Red Sea (Dahab). Visa on arrival for many nationalities — verify yours.",
    },
    {
      name: "Thailand",
      countryCode: "TH",
      lat: 13.74,
      lng: 100.52,
      arrivalDate: "2026-12-04",
      departureDate: "2026-12-12",
      description:
        "Bangkok base. Good hub for onward SE Asia or north-Asia flights.",
    },
    {
      name: "Japan — seasonal work",
      countryCode: "JP",
      lat: 42.86,
      lng: 140.69,
      arrivalDate: "2026-12-15",
      departureDate: "2027-02-28",
      description:
        "Ski-resort seasonal work (e.g. Niseko). Apply to resorts directly a few months ahead. A Working Holiday Visa is usually needed — one-per-country lifetime for most nationalities, so plan accordingly.",
    },
    {
      name: "Australia",
      countryCode: "AU",
      lat: -33.87,
      lng: 151.21,
      arrivalDate: "2027-03-05",
      departureDate: "2027-05-20",
      description:
        "Sydney base. 1–3 months depending on whether a work placement lands. Working Holiday Visa eligible for many nationalities.",
    },
    {
      name: "New Zealand",
      countryCode: "NZ",
      lat: -41.29,
      lng: 174.78,
      arrivalDate: "2027-05-22",
      departureDate: "2027-07-15",
      description:
        "Buffer leg. South Island road trip (Queenstown, Milford Sound, West Coast). Or swap for somewhere cheaper if budget runs lean.",
    },
  ];

  const created: { id: string; idx: number }[] = [];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const loc = await prisma.location.create({
      data: {
        tripId: trip.id,
        name: leg.name,
        countryCode: leg.countryCode,
        lat: leg.lat,
        lng: leg.lng,
        arrivalDate: new Date(leg.arrivalDate),
        departureDate: new Date(leg.departureDate),
        orderIndex: i,
        status: "PLANNED",
        description: leg.description,
      },
    });
    created.push({ id: loc.id, idx: i });
  }

  // Brazil sub-locations
  const brazil = created[0];
  if (brazil) {
    const subs = [
      { name: "Salvador",        lat: -12.97, lng: -38.50, arrival: "2026-08-15", dep: "2026-08-22" },
      { name: "Recife / Olinda", lat: -8.05,  lng: -34.88, arrival: "2026-08-22", dep: "2026-08-28" },
      { name: "Manaus + Amazon", lat: -3.12,  lng: -60.02, arrival: "2026-08-30", dep: "2026-09-05" },
      { name: "Salvador → Rio coast", lat: -16.42, lng: -39.07, arrival: "2026-09-06", dep: "2026-09-18" },
      { name: "Rio de Janeiro",  lat: -22.91, lng: -43.17, arrival: "2026-09-18", dep: "2026-09-30" },
    ];
    for (let i = 0; i < subs.length; i++) {
      const s = subs[i];
      await prisma.location.create({
        data: {
          tripId: trip.id,
          parentId: brazil.id,
          name: s.name,
          countryCode: "BR",
          lat: s.lat,
          lng: s.lng,
          arrivalDate: new Date(s.arrival),
          departureDate: new Date(s.dep),
          orderIndex: i,
          status: "PLANNED",
        },
      });
    }
  }

  // Edges between top-level legs
  const edges: Array<{ from: number; to: number; modes: any[]; preferred?: string }> = [
    { from: 0, to: 1, modes: [{ mode: "flight", durationHrs: 8, costUsd: 380, notes: "GIG → EZE then bus or short flight to FTE" }], preferred: "flight" },
    { from: 1, to: 2, modes: [{ mode: "flight", durationHrs: 22, costUsd: 950, notes: "EZE → MAD → CMN; long but commonly cheapest" }], preferred: "flight" },
    { from: 2, to: 3, modes: [{ mode: "flight", durationHrs: 5, costUsd: 180, notes: "CMN → CAI" }], preferred: "flight" },
    { from: 3, to: 4, modes: [{ mode: "flight", durationHrs: 9, costUsd: 480, notes: "CAI → BKK" }], preferred: "flight" },
    { from: 4, to: 5, modes: [{ mode: "flight", durationHrs: 6.5, costUsd: 320, notes: "BKK → CTS via TPE" }], preferred: "flight" },
    { from: 5, to: 6, modes: [{ mode: "flight", durationHrs: 10, costUsd: 600, notes: "CTS → SYD via NRT" }], preferred: "flight" },
    { from: 6, to: 7, modes: [{ mode: "flight", durationHrs: 3, costUsd: 220, notes: "SYD → AKL or WLG" }], preferred: "flight" },
  ];
  for (const e of edges) {
    const f = created[e.from], t = created[e.to];
    if (!f || !t) continue;
    await prisma.edge.create({
      data: {
        tripId: trip.id,
        fromLocationId: f.id,
        toLocationId: t.id,
        modes: JSON.stringify(e.modes),
        preferredMode: e.preferred,
        bookingStatus: "UNPLANNED",
      },
    });
  }

  // Seed a few sample tasks
  const taskSeeds = [
    { category: "DOC",     priority: "P0", title: "Pin hard-date anchors (festivals, flights, start dates)", notes: "Lock anything immovable first — everything else sequences around it." },
    { category: "VACCINE", priority: "P0", title: "Yellow fever vaccine", notes: "Required for Amazon entry; often required by the next country if your last entry was Brazil." },
    { category: "VISA",    priority: "P1", title: "Japan Working Holiday Visa", notes: "One-per-country lifetime for most nationalities. Don't burn it elsewhere first." },
    { category: "JOB",     priority: "P1", title: "Apply to ski-resort seasonal roles (a few months ahead)", notes: "Apply directly to resorts for the winter season." },
    { category: "DOC",     priority: "P1", title: "Research Morocco + Egypt legs", notes: "" },
    { category: "DOC",     priority: "P1", title: "Confirm Patagonia entry side", notes: "El Chaltén AR (Fitz Roy / day hikes) seeded; alternative is Torres del Paine CL (W circuit, ~5 days)." },
    { category: "MONEY",   priority: "P1", title: "Travel insurance", notes: "Required for many Working Holiday Visas and some hostels." },
    { category: "GEAR",    priority: "P2", title: "Backpack + travel gear shakedown", notes: "Test the kit on a weekend trip before flying." },
  ];
  for (const t of taskSeeds) {
    await prisma.task.create({
      data: {
        tripId: trip.id,
        category: t.category,
        priority: t.priority,
        title: t.title,
        notes: t.notes || null,
        status: "TODO",
      },
    });
  }

  // Seed sample user-namespace memory so Compass has context on first turn.
  // Replace these with your own facts (or let Compass learn them in chat).
  const userMem = [
    { key: "name", value: JSON.stringify("Traveler") },
    { key: "interests", value: JSON.stringify(["hiking", "skiing"]) },
    { key: "wants_workaway", value: JSON.stringify(true) },
    { key: "tone", value: JSON.stringify("dry, direct, no preamble") },
  ];
  for (const m of userMem) {
    await prisma.memory.create({ data: { namespace: "user", key: m.key, value: m.value } });
  }

  console.log(`Seeded trip ${trip.id} with ${created.length} top-level locations + sub-locations + edges + tasks + memory.`);
}

main()
  .catch(async (e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
