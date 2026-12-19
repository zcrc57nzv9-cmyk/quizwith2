
const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const crypto = require("crypto");
const questions = require("./public/questions.json");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true, questions: questions.length }));

const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const cleanName = (s) => String(s || "").trim().replace(/[<>]/g, "").slice(0, 18);
const makeCode = () => {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
};
const publicPlayers = (room) => [...room.players.values()].map(p => ({
  id: p.id, name: p.name, score: p.score, answered: p.answered,
  isHost: p.id === room.hostId
}));
function roomSnapshot(room) {
  return {
    code: room.code, players: publicPlayers(room), hostId: room.hostId,
    phase: room.phase, questionNumber: room.questionIndex + 1,
    totalQuestions: 10, timeLimit: room.timeLimit,
    question: room.current ? {
      id: room.current.id, question: room.current.question,
      options: room.current.options
    } : null,
    deadline: room.deadline,
    reveal: room.reveal ? { correctAnswer: room.reveal.correctAnswer, results: room.reveal.results } : null
  };
}
function broadcast(room) { io.to(room.code).emit("room:update", roomSnapshot(room)); }
// Semantic answer families keep all four choices plausible for the question.
// This is deliberately rule-based: no AI/API calls are used.
function inferAnswerType(item) {
  const q = String(item.question || "").toLowerCase().replace(/ё/g, "е");
  const a = String(item.answer || "").trim();
  const al = a.toLowerCase().replace(/ё/g, "е");

  if (/в каком году|какого года|в каком веке|в каком столетии|когда (?:произош|начал|законч|был|была|было|создал|основан|образован|подписан)|год[уы]?\s+/.test(q)) return "year";
  if (/^сколько\b|каково количество|какое количество/.test(q)) return "number";
  if (/кто\b|кем был|кем стала|чьим сыном|чья дочь|кто написал|кто основал|кто возглав/.test(q)) return "person";
  if (/какой город|каком городе|какого города|какая столица|столиц|в какой город|из какого города|какой населенный пункт/.test(q)) return "city";
  if (/какое государство|какая страна|какой страной|каких стран|какие государства|как называлось государство|какая республика/.test(q)) return "state";
  if (/какая война|какой войн|какое сражение|какая битва|как называлась война|как называлось сражение/.test(q)) return "war";
  if (/какой договор|какой мир|как назывался.*договор|как назывался.*\bмир\b|какое соглашение/.test(q)) return "treaty";
  if (/какая организация|какой орган|какой совет|какая комиссия|какая служба|аббревиатур|что означала аббревиатура|что означает аббревиатура/.test(q)) return "organization";
  if (/бомб|оруж|танк|самолет|самолёт|ракета|корабл|подводн/.test(q)) return "weapon";
  if (/какая религ|какую религ|какой вер|какое вероисповед/.test(q)) return "religion";
  if (/какая река|какое море|какое озеро|какая гора|какой остров|какой полуостров|какой пролив/.test(q)) return "geography";
  if (/как называл|как называется|какое название|каким термином|что означал|что означает|как называли/.test(q)) {
    if (/княз|правител|император|царь|корол|генерал|маршал|президент/.test(q)) return "person";
    if (/организац|совет|комиссариат|служб|аббревиатур/.test(q)) return "organization";
    if (/договор|мир|соглашен/.test(q)) return "treaty";
    if (/войн|битв|сражен/.test(q)) return "war";
    if (/город|столиц/.test(q)) return "city";
    if (/государств|республик|стран/.test(q)) return "state";
    return "term";
  }

  // Answer-shape fallback for less explicit question wording.
  if (/^\d{3,4}\s*год(?:а)?$/i.test(a)) return "year";
  if (/^(?:город|село|деревня)\b/i.test(a)) return "city";
  if (/^(?:республика|империя|королевство|государство|княжество)\b/i.test(a)) return "state";
  if (/^(?:война|битва|сражение|операция)\b/i.test(a)) return "war";
  if (/^(?:договор|мир|соглашение)\b/i.test(a)) return "treaty";
  if (/^(?:совет|комитет|комиссия|организация|служба|министерство)\b/i.test(a)) return "organization";
  return "term";
}
function makeOptions(question) {
  const answerType = inferAnswerType(question);
  const answer = String(question.answer || "").trim();
  const normalized = value => String(value || "").trim().toLocaleLowerCase("ru").replace(/ё/g, "е");
  let pool = questions.filter(candidate =>
    candidate.id !== question.id &&
    normalized(candidate.answer) !== normalized(answer) &&
    inferAnswerType(candidate) === answerType
  );

  // Prefer the same historical chapter, but never sacrifice semantic fit just
  // to fill the options from an unrelated chapter.
  const sameCategory = pool.filter(candidate => candidate.category === question.category);
  if (sameCategory.length >= 3) pool = sameCategory;

  // For people, avoid generic/non-person answers such as "Автор неизвестен".
  if (answerType === "person") {
    const namedPeople = pool.filter(candidate => {
      const value = String(candidate.answer || "").trim();
      return value.length >= 4 && !/неизвестен|неизвестна|не установ|народ|жител|населени/i.test(value);
    });
    if (namedPeople.length >= 3) pool = namedPeople;
  }

  const unique = [...new Map(pool.map(candidate => [normalized(candidate.answer), candidate])).values()];
  for (let i = unique.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }

  // A tiny curated bank handles rare, highly specific subtypes that occur
  // only once in the source (for example Soviet thermonuclear bomb names).
  // These are deliberately close alternatives, not AI-generated content.
  let curated = [];
  const qText = String(question.question || "").toLowerCase().replace(/ё/g, "е");
  if (/водородн.*бомб|термоядерн.*бомб/.test(qText)) {
    curated = ["РДС-1", "РДС-37", "АН602 («Царь-бомба»)" ];
  }

  let distractors = unique.slice(0, 3).map(candidate => candidate.answer);
  if (curated.length) distractors = curated;
  if (distractors.length < 3) {
    const fallback = questions.filter(candidate => candidate.id !== question.id && normalized(candidate.answer) !== normalized(answer));
    for (let i = fallback.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [fallback[i], fallback[j]] = [fallback[j], fallback[i]];
    }
    for (const candidate of fallback) {
      if (distractors.length >= 3) break;
      if (!distractors.some(value => normalized(value) === normalized(candidate.answer))) distractors.push(candidate.answer);
    }
  }
  const options = [answer, ...distractors];
  for (let i = options.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [options[i], options[j]] = [options[j], options[i]];
  }
  return options;
}
function clearRoomTimers(room) {
  if (room.timer) clearTimeout(room.timer);
  if (room.revealTimer) clearTimeout(room.revealTimer);
  room.timer = null; room.revealTimer = null;
}
function revealQuestion(room) {
  if (!room || room.phase !== "question") return;
  clearRoomTimers(room);
  room.phase = "reveal";
  room.reveal = {
    correctAnswer: room.current.answer,
    results: publicPlayers(room).map(p => ({ id: p.id, name: p.name, score: p.score, answered: p.answered }))
  };
  broadcast(room);
  room.revealTimer = setTimeout(() => advanceQuestion(room), 4500);
}
function advanceQuestion(room) {
  if (!room) return;
  clearRoomTimers(room);
  room.questionIndex += 1;
  if (room.questionIndex >= room.round.length) {
    room.phase = "finished";
    room.current = null;
    room.reveal = null;
    broadcast(room);
    return;
  }
  startQuestion(room);
}
function startQuestion(room) {
  const q = room.round[room.questionIndex];
  room.current = { ...q, options: makeOptions(q) };
  room.phase = "question";
  room.reveal = null;
  room.deadline = Date.now() + room.timeLimit * 1000;
  for (const player of room.players.values()) player.answered = false;
  broadcast(room);
  room.timer = setTimeout(() => revealQuestion(room), room.timeLimit * 1000);
}
function removePlayer(socket, room) {
  if (!room) return;
  room.players.delete(socket.id);
  if (room.players.size === 0) {
    clearRoomTimers(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }
  broadcast(room);
}

io.on("connection", socket => {
  socket.on("room:create", ({ name, timeLimit } = {}, cb = () => {}) => {
    name = cleanName(name);
    if (!name) return cb({ ok: false, error: "Введи своё имя." });
    const limit = [10, 20, 30].includes(Number(timeLimit)) ? Number(timeLimit) : 20;
    const code = makeCode();
    const room = {
      code, hostId: socket.id, players: new Map(),
      phase: "lobby", timeLimit: limit, questionIndex: -1,
      round: [], current: null, reveal: null, deadline: null,
      timer: null, revealTimer: null
    };
    room.players.set(socket.id, { id: socket.id, name, score: 0, answered: false });
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    cb({ ok: true, room: roomSnapshot(room) });
    broadcast(room);
  });

  socket.on("room:join", ({ name, code } = {}, cb = () => {}) => {
    name = cleanName(name);
    code = String(code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!name) return cb({ ok: false, error: "Введи своё имя." });
    if (!room) return cb({ ok: false, error: "Комната с таким кодом не найдена." });
    if (room.phase !== "lobby") return cb({ ok: false, error: "Игра уже началась. Создай новую комнату или попроси ведущего перезапустить игру." });
    if (room.players.size >= 20) return cb({ ok: false, error: "В комнате уже максимум игроков (20)." });
    if ([...room.players.values()].some(p => p.name.toLowerCase() === name.toLowerCase()))
      return cb({ ok: false, error: "Игрок с таким именем уже есть в комнате." });
    room.players.set(socket.id, { id: socket.id, name, score: 0, answered: false });
    socket.join(code);
    socket.data.roomCode = code;
    cb({ ok: true, room: roomSnapshot(room) });
    broadcast(room);
  });

  socket.on("game:start", ({ timeLimit } = {}, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Комната не найдена." });
    if (socket.id !== room.hostId) return cb?.({ ok: false, error: "Начать игру может только создатель комнаты." });
    if (room.phase !== "lobby") return cb?.({ ok: false, error: "Игра уже запущена." });
    if (room.players.size < 2) return cb?.({ ok: false, error: "Для игры нужно хотя бы два игрока." });
    room.timeLimit = [10, 20, 30].includes(Number(timeLimit)) ? Number(timeLimit) : room.timeLimit;
    room.round = [...questions];
    for (let i = room.round.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1); [room.round[i], room.round[j]] = [room.round[j], room.round[i]];
    }
    room.round = room.round.slice(0, 10);
    room.questionIndex = 0;
    for (const p of room.players.values()) { p.score = 0; p.answered = false; }
    cb?.({ ok: true });
    startQuestion(room);
  });

  socket.on("game:answer", ({ answer } = {}, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || room.phase !== "question") return cb({ ok: false, error: "Сейчас нельзя ответить." });
    if (player.answered) return cb({ ok: false, error: "Ты уже ответил на этот вопрос." });
    if (Date.now() > room.deadline) {
      revealQuestion(room);
      return cb({ ok: false, error: "Время вышло." });
    }
    if (!room.current.options.includes(answer)) return cb({ ok: false, error: "Некорректный вариант ответа." });
    player.answered = true;
    const correct = answer === room.current.answer;
    if (correct) {
      const secondsLeft = Math.max(0, Math.ceil((room.deadline - Date.now()) / 1000));
      player.score += 100 + secondsLeft * 10;
    }
    cb({ ok: true, correct });
    broadcast(room);
    if ([...room.players.values()].every(p => p.answered)) revealQuestion(room);
  });

  socket.on("room:leave", () => {
    const room = rooms.get(socket.data.roomCode);
    if (room) removePlayer(socket, room);
    socket.data.roomCode = null;
    socket.leave(room?.code || "");
  });

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.roomCode);
    if (room) removePlayer(socket, room);
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`Quiz server listening on ${PORT}`));
