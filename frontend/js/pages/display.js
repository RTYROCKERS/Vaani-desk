// /display — lobby TV: numbers + rooms only. Serialized FIFO announcements: chime → speak twice → 4 s gap.
import { api } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, clear, debounce } from "../ui.js";
import { chime, speak, audioCtx, unlockAudio } from "../audio.js";

mountStatusBar("Lobby display", { home: false });
let audioOn = false, lastSeq = 0, playing = false, inited = false;
const queue = [];
const seen = new Set();

const refresh = debounce(async () => {
  try {
    const d = await api("/api/display/state");
    if (!inited) { lastSeq = Math.max(lastSeq, d.last_announcement_seq); inited = true; } // no replay of history on first load
    render(d.boards);
  } catch { /* offline banner is shown by ws_client */ }
}, 200);

function render(boards) {
  const box = clear($("#boards"));
  boards.forEach((b) => box.append(h("article", { class: "board", id: `b-${b.opd_code}`, style: { "--c": b.line_color || "#4c7ab0" },
    "data-testid": `board-${b.opd_code}` },
    h("h2", {}, b.name_hi), h("div", { class: "en" }, `${b.name_en} · कमरा / Room ${b.room_number}`),
    h("div", { class: "now", "data-testid": `now-${b.opd_code}` }, b.now_serving ?? "—"),
    h("div", { class: "room" }, b.now_serving ? `→ कमरा ${b.room_number}` : " "),
    h("div", { class: `st ${b.doctor_status}` }, { IN_OPD: "डॉक्टर मौजूद · In OPD", ON_BREAK: "डॉक्टर ब्रेक पर · On Break", CLOSED: "बंद · Closed" }[b.doctor_status] || ""),
    h("div", { class: "next" }, "Up next: ", b.up_next.length ? b.up_next.map((n) => h("b", {}, n)) : "—"))));
}

function enqueue(a) {
  if (!a || seen.has(a.seq)) return;
  seen.add(a.seq);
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
    $("#now-announcing").textContent = `🔊 Token ${a.token_number} → Room ${a.room_number}`;
    if (audioOn) {
      if (a.chime !== false) await chime();
      for (let i = 0; i < (a.repeat || 2); i++) {
        await speak(a.line_hi || a.line_hinglish, { browserText: a.line_hi || a.line_hinglish });
      }
    } else {
      await new Promise((r) => setTimeout(r, 2500));
    }
    await new Promise((r) => setTimeout(r, a.gap_ms ?? 4000)); // never overlap: enforced gap
  }
  $("#now-announcing").textContent = "";
  playing = false;
}

async function catchUp() {
  if (!inited) return;
  try { (await api(`/api/display/announcements?after=${lastSeq}`)).forEach(enqueue); } catch { /* offline */ }
}

$("#btn-enable").onclick = () => {
  audioCtx(); unlockAudio(); audioOn = true; $("#enable").hidden = true;
  try { speechSynthesis.getVoices(); } catch { /* no speech API */ }
  chime();
};
setInterval(() => { $("#clock").textContent = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }); }, 1000);

refresh();
connectWS("display", {
  onOpen: () => { refresh(); catchUp(); }, // clean recovery after reconnect
  onEvent: (e) => {
    if (e.type === "display_announce") { enqueue(e.payload); refresh(); }
    if (e.type === "queue_update") refresh();
  },
});
setInterval(refresh, 30000);
