// /display — lobby TV: numbers + rooms only. Serialized FIFO announcements: chime → speak twice → 4 s gap.
import { api } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, clear, debounce, OPD_COLORS } from "../ui.js";
import { svgIcon } from "../icons.js";
import { chime, speak, audioCtx, unlockAudio } from "../audio.js";

mountStatusBar("Lobby display", { home: false });
let audioOn = false, lastSeq = 0, playing = false, inited = false, bootId = null;
const queue = [];
const seen = new Set();
const STATUS_LABELS = {
  IN_OPD: "डॉक्टर मौजूद · In OPD",
  ON_BREAK: "डॉक्टर ब्रेक पर · On Break",
  CLOSED: "बंद · Closed",
};

function syncBoot(nextBoot) {
  if (!nextBoot) return;
  if (bootId && bootId !== nextBoot) {
    // Backend restarted: announce_seq started over at 1, so reset local dedupe state
    seen.clear();
    lastSeq = 0;
  }
  bootId = nextBoot;
}

const refresh = debounce(async () => {
  try {
    const d = await api("/api/display/state");
    syncBoot(d.boot_id);
    if (!inited) { lastSeq = Math.max(lastSeq, d.last_announcement_seq); inited = true; } // no replay of history on first load
    render(d.boards);
  } catch { /* offline banner is shown by ws_client */ }
}, 200);

function ensureBoard(b) {
  const id = `b-${b.opd_code}`;
  let el = document.getElementById(id);
  if (el) return el;
  const col = (OPD_COLORS[b.opd_code] && OPD_COLORS[b.opd_code].color) || b.line_color || "#1d63b8";
  el = h("article", {
    class: "board", id, style: { "--c": col }, "data-testid": `board-${b.opd_code}`,
  },
  h("div", {},
    h("h2", { class: "hi" }),
    h("div", { class: "en" })),
  h("div", {},
    h("div", { class: "now", "data-testid": `now-${b.opd_code}` }),
    h("div", { class: "room" }),
    h("div", { class: "st" })),
  h("div", { class: "next" }));
  $("#boards").append(el);
  return el;
}

const IDLE_ANN = "कृपया अपने टोकन नंबर की घोषणा सुनें · Listen for your token announcement";
const IDLE_TEXT = {
  IN_OPD: ["प्रतीक्षा में", "Waiting to call next token"],
  ON_BREAK: ["ब्रेक पर", "Doctor on short break"],
  CLOSED: ["बंद", "OPD closed for today"],
};

/** Patch boards in-place so an active .called spotlight animation is never wiped by a refresh. */
function render(boards) {
  boards.forEach((b) => {
    const el = ensureBoard(b);
    el.querySelector(".hi").textContent = b.name_hi;
    el.querySelector(".en").textContent = `${b.name_en} · कमरा / Room ${b.room_number}`;
    const nowEl = el.querySelector(".now");
    const roomEl = el.querySelector(".room");
    if (b.now_serving !== null && b.now_serving !== undefined) {
      nowEl.className = "now";
      nowEl.textContent = b.now_serving;
      roomEl.className = "room";
      roomEl.textContent = `→ कमरा ${b.room_number} · Room ${b.room_number}`;
    } else {
      const [hiIdle, enIdle] = IDLE_TEXT[b.doctor_status] || IDLE_TEXT.IN_OPD;
      nowEl.className = "now idle";
      nowEl.textContent = hiIdle;
      roomEl.className = "room idle";
      roomEl.textContent = enIdle;
    }
    const st = el.querySelector(".st");
    st.className = `st ${b.doctor_status}`;
    st.textContent = STATUS_LABELS[b.doctor_status] || "";
    const nx = clear(el.querySelector(".next"));
    nx.append("Up next:", " ", ...(b.up_next.length ? b.up_next.map((n) => h("b", {}, n)) : ["—"]));
  });
}

function enqueue(a) {
  if (!a || seen.has(a.seq)) return;
  seen.add(a.seq);
  if (seen.size > 500) {
    // Keep memory bounded on 24/7 lobby TVs
    const keep = Array.from(seen).slice(-200);
    seen.clear();
    keep.forEach((x) => seen.add(x));
  }
  lastSeq = Math.max(lastSeq, a.seq);
  queue.push(a);
  queue.sort((x, y) => x.seq - y.seq);
  pump();
}

async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const a = queue.shift();
    const board = document.getElementById(`b-${a.opd_code}`);
    if (board) { board.classList.remove("called"); void board.offsetWidth; board.classList.add("called"); }
    const ann = $("#now-announcing");
    ann.className = "tv-ann";
    ann.textContent = `🔊 Token ${a.token_number} → कमरा / Room ${a.room_number}`;
    if (audioOn) {
      if (a.chime !== false) await chime();
      for (let i = 0; i < (a.repeat || 2); i++) {
        await speak(a.line_hi || a.line_hinglish, { browserText: a.line_hi || a.line_hinglish });
      }
    } else {
      await new Promise((r) => setTimeout(r, 2500));
    }
    await new Promise((r) => setTimeout(r, a.gap_ms ?? 4000)); // never overlap: enforced gap
    if (board) board.classList.remove("called");
  }
  const ann = $("#now-announcing");
  ann.className = "tv-ann idle";
  ann.textContent = IDLE_ANN;
  playing = false;
}

async function catchUp() {
  if (!inited) return;
  try { (await api(`/api/display/announcements?after=${lastSeq}`)).forEach(enqueue); } catch { /* offline */ }
}

$("#btn-enable").prepend(svgIcon("volume", { size: 28 }), " ");
$("#btn-enable").onclick = () => {
  audioCtx(); unlockAudio(); audioOn = true;
  $("#enable").hidden = true;
  $("#audio-pill").hidden = false;
  try { speechSynthesis.getVoices(); } catch { /* no speech API */ }
  chime();
};
const updateClock = () => {
  $("#clock").textContent = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
};
updateClock();
setInterval(updateClock, 1000);

refresh();
connectWS("display", {
  onOpen: () => { refresh(); catchUp(); }, // clean recovery after reconnect
  onEvent: (e) => {
    if (e.type === "hello" && e.payload) syncBoot(e.payload.boot_id);
    if (e.type === "display_announce") { enqueue(e.payload); refresh(); }
    if (e.type === "queue_update") refresh();
  },
});
setInterval(refresh, 30000);
