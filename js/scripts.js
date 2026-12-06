const STATION = "9410660";
const TIME_ZONE = "America/Los_Angeles";
const LOCATION_NAME = "Los Angeles, CA";
// Left/right margins leave room for the arrow buttons; top leaves room for the header
const MARGIN = { top: 240, right: 90, bottom: 60, left: 90 };

// The two wave layers: length = distance between crests, amplitude = wave height (px)
const WAVES = [
  { id: "wave-back", length: 520, amplitude: 10 },
  { id: "wave-front", length: 360, amplitude: 7 },
];

let predictions = []; // smooth curve points for the day being shown
let highLows = [];    // high/low tide points for the day being shown
let dayOffset = 0;        // day currently shown: 0 = today, -1 = yesterday, 1 = tomorrow
let requestedOffset = 0;  // day the most recent click asked for (may still be loading)
let knownToday = null;    // the LA date (YYYYMMDD) we last saw as "today"
const cache = new Map();  // YYYYMMDD -> { curve, extremes }

// ---------- Helpers ----------

function pad(n) {
  return String(n).padStart(2, "0");
}

// Current date/time pieces in Los Angeles, regardless of the browser's time zone
function getLATime(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

// Today's date in LA as YYYYMMDD
function todayYMD() {
  const t = getLATime();
  return `${t.year}${pad(t.month)}${pad(t.day)}`;
}

// The LA date `offset` days from today, as YYYYMMDD
function ymdForOffset(offset) {
  const t = getLATime();
  // Date.UTC handles month/year rollovers for us (e.g. Dec 31 + 1 day)
  const d = new Date(Date.UTC(t.year, t.month - 1, t.day + offset));
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

// Minutes since midnight in LA
function minutesNow() {
  const t = getLATime();
  return t.hour * 60 + t.minute;
}

// 0–1439 minutes since midnight -> "3:14 PM"
function formatMinutes(m) {
  const h24 = Math.floor(m / 60);
  const min = m % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${pad(min)} ${suffix}`;
}

function relativeLabel(offset) {
  if (offset === -1) return "Yesterday";
  if (offset === 1) return "Tomorrow";
  return offset < 0 ? `${-offset} days ago` : `In ${offset} days`;
}

// ---------- Fetch data from NOAA ----------

async function fetchTides(interval, ymd) {
  const url =
    "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter" +
    `?product=predictions&application=TideTracker` +
    `&begin_date=${ymd}&end_date=${ymd}` +
    `&datum=MLLW&station=${STATION}` +
    `&time_zone=lst_ldt&units=english&interval=${interval}&format=json`;

  const res = await fetch(url);
  const data = await res.json();

  if (!data.predictions) {
    throw new Error("No predictions returned from NOAA");
  }

  // t looks like "2026-12-05 14:36"
  return data.predictions.map((p) => {
    const [h, m] = p.t.split(" ")[1].split(":").map(Number);
    return { minutes: h * 60 + m, value: parseFloat(p.v), type: p.type };
  });
}

// Gets a day's data, using the cache if we've already loaded it
async function getDayData(ymd) {
  if (cache.has(ymd)) return cache.get(ymd);

  const [curve, extremes] = await Promise.all([
    fetchTides(6, ymd),
    fetchTides("hilo", ymd),
  ]);
  const data = { curve, extremes };
  cache.set(ymd, data);
  return data;
}

// ---------- Showing a day ----------

async function showDay(offset) {
  requestedOffset = offset;

  try {
    const data = await getDayData(ymdForOffset(offset));

    // If the user clicked again while this was loading, a newer request wins
    if (offset !== requestedOffset) return;

    dayOffset = offset;
    predictions = data.curve;
    highLows = data.extremes;
    document.getElementById("location").textContent = LOCATION_NAME;
    updateHeader();
    draw();
  } catch (err) {
    console.error(err);
    if (offset !== requestedOffset) return;

    // Stay on the day we were already showing and flash an error
    requestedOffset = dayOffset;
    const loc = document.getElementById("location");
    loc.textContent = "Couldn't load tide data";
    setTimeout(() => (loc.textContent = LOCATION_NAME), 3000);
  }
}

// If the LA date has rolled over, drop old data and jump back to the new "today"
function checkNewDay() {
  const today = todayYMD();
  if (today !== knownToday) {
    knownToday = today;
    cache.clear();
    showDay(0);
  }
}

// ---------- Header (date + clock + Today button) ----------

function updateHeader() {
  // The date shown is the day being viewed
  const ymd = ymdForOffset(dayOffset);
  const viewed = new Date(
    Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), 12)
  );
  document.getElementById("date").textContent = viewed.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  // Today shows the live clock; other days show a label like "Tomorrow"
  document.getElementById("time").textContent =
    dayOffset === 0
      ? new Date().toLocaleTimeString("en-US", {
          timeZone: TIME_ZONE,
          hour: "numeric",
          minute: "2-digit",
        })
      : relativeLabel(dayOffset);

  // The Today button only appears when you're looking at another day
  document.getElementById("today").classList.toggle("visible", dayOffset !== 0);
}

// ---------- Current water level (interpolated) ----------

function currentLevel(nowMin) {
  for (let i = 0; i < predictions.length - 1; i++) {
    const a = predictions[i];
    const b = predictions[i + 1];
    if (nowMin >= a.minutes && nowMin <= b.minutes) {
      const t = (nowMin - a.minutes) / (b.minutes - a.minutes);
      return a.value + t * (b.value - a.value);
    }
  }
  return predictions[predictions.length - 1].value;
}

// ---------- Drawing ----------

// A wavy surface (centered on y = 0) that extends one wavelength past the right
// edge, so sliding it left by exactly one wavelength loops seamlessly.
function buildWavePath(width, height, length, amplitude) {
  const total = width + length;
  let d = "";
  for (let px = 0; px <= total; px += 8) {
    const wy = amplitude * Math.sin((px / length) * 2 * Math.PI);
    d += `${px === 0 ? "M" : " L"}${px},${wy.toFixed(2)}`;
  }
  d += ` L${total},${height} L0,${height} Z`;
  return d;
}

// animate = false makes the water jump instantly (used while resizing the window)
function draw(animate = true) {
  if (predictions.length === 0) return;

  const svg = document.getElementById("chart");
  const W = window.innerWidth;
  const H = window.innerHeight;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const plotW = W - MARGIN.left - MARGIN.right;
  const plotH = H - MARGIN.top - MARGIN.bottom;

  const values = predictions.map((p) => p.value);
  const min = Math.min(...values) - 0.5;
  const max = Math.max(...values) + 0.5;

  const x = (minutes) => MARGIN.left + (minutes / 1440) * plotW;
  const y = (value) => MARGIN.top + ((max - value) / (max - min)) * plotH;

  // Today: water follows the current time. Other days: water sits at the day's high.
  const isToday = dayOffset === 0;
  const nowMin = minutesNow();
  const level = isToday ? currentLevel(nowMin) : Math.max(...values);
  const waterY = y(level);

  // ----- Water (persistent elements, so the wave animation never restarts) -----
  const water = document.getElementById("water");
  WAVES.forEach((w) => {
    const el = document.getElementById(w.id);
    el.setAttribute("d", buildWavePath(W, H, w.length, w.amplitude));
    el.style.setProperty("--wave-length", `${w.length}px`);
  });

  if (animate) {
    water.style.transform = `translateY(${waterY}px)`;
  } else {
    water.style.transition = "none";
    water.style.transform = `translateY(${waterY}px)`;
    water.getBoundingClientRect(); // force the browser to apply it before re-enabling the transition
    water.style.transition = "";
  }

  // ----- Chart (redrawn each time) -----
  const path = predictions
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.minutes)},${y(p.value)}`)
    .join(" ");

  const hourLabels = [0, 6, 12, 18, 24]
    .map((h) => {
      const label = h === 0 || h === 24 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`;
      return `<text x="${x(h * 60)}" y="${H - 24}" text-anchor="middle" font-size="14" fill="#0b3954">${label}</text>`;
    })
    .join("");

  const hlLabels = highLows
    .map((p) => {
      const isHigh = p.type === "H";
      const ly = isHigh ? y(p.value) - 16 : y(p.value) + 28;
      return `
        <circle cx="${x(p.minutes)}" cy="${y(p.value)}" r="4" fill="#0b3954"/>
        <text x="${x(p.minutes)}" y="${ly}" text-anchor="middle" font-size="14" fill="#0b3954">
          ${isHigh ? "High" : "Low"} ${p.value.toFixed(1)} ft · ${formatMinutes(p.minutes)}
        </text>`;
    })
    .join("");

  // Current-time marker only exists on today's chart
  const marker = isToday
    ? `
    <circle cx="${x(nowMin)}" cy="${waterY}" r="9" fill="white" stroke="#0b3954" stroke-width="3"/>
    <text x="${x(nowMin)}" y="${waterY - 18}" text-anchor="middle" font-size="16" font-weight="bold" fill="#0b3954">
      ${level.toFixed(1)} ft
    </text>`
    : "";

  document.getElementById("plot").innerHTML = `
    <path d="${path}" fill="none" stroke="#0b3954" stroke-width="3" stroke-linejoin="round"/>
    ${hlLabels}
    ${hourLabels}
    ${marker}
  `;
}

// ---------- Start ----------

async function init() {
  knownToday = todayYMD();
  updateHeader();
  setInterval(updateHeader, 1000);

  // Arrow buttons (clicks stack up, so rapid clicking keeps moving day by day)
  document.getElementById("prev").addEventListener("click", () => showDay(requestedOffset - 1));
  document.getElementById("next").addEventListener("click", () => showDay(requestedOffset + 1));
  document.getElementById("today").addEventListener("click", () => showDay(0));

  // Keyboard arrows do the same thing
  document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") showDay(requestedOffset - 1);
    if (e.key === "ArrowRight") showDay(requestedOffset + 1);
  });

  await showDay(0);

  // While resizing, snap the water into place instead of gliding
  window.addEventListener("resize", () => draw(false));

  // Every minute: check for a new day, then nudge the water level
  setInterval(() => {
    checkNewDay();
    draw();
  }, 60 * 1000);

  // When the tab becomes visible again (e.g. laptop wakes up), catch up right away
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkNewDay();
      updateHeader();
      draw();
    }
  });
}

init();