// Your settings. The dashboard reads this file; edit it, then run `npm run deploy`.
// Times are minutes after midnight in the TV's own clock (5 * 60 = 5:00 am).
const CONFIG = {
  location: { lat: 40.713, lon: -74.006 },   // weather and sunrise/sunset (setup fills this in)
  name: "friend",
  // When each card shows (minutes after midnight).
  morningStart: 5 * 60,    // morning routine starts here, never earlier; before this it is still last night
  morningEnd: 10 * 60,     // morning routine gives way to the day even if steps are left
  nightStart: 21 * 60,     // night routine
  autoSleep: 1 * 60,       // falls asleep on its own if you forget the switch
  leaveBufferMin: 10,      // "Leave in N min" counts down to this long before your first event
  // key is what's saved in Notion's Habit Log (keep it once you start logging); label is what the TV shows.
  // icon: gym, book, water, room, post or flame
  habits: [
    { key: "Exercise", label: "Exercise", icon: "gym", color: "#7b84d6" },
    { key: "Read", label: "Read", icon: "book", color: "#e58f7b" },
    { key: "Water", label: "Drink water", icon: "water", color: "#5aa8d6" },
    { key: "Tidy", label: "Tidy room", icon: "room", color: "#d49a3f" },
  ],
  routines: {
    morning: ["Drink water", "Skincare", "Make the bed", "Look at today's plan"],
    night: ["Wash my face", "Brush my teeth", "Plan tomorrow", "Phone on the charger"],
  },
  // Calendar events matching this are left off the month view (null shows everything).
  monthHide: null,
  feedRefreshMin: 5,
  weatherRefreshMin: 10,
  reloadHours: 6,
};
