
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
function makeOptions(question) {
  const pool = questions.filter(q => q.category === question.category && q.id !== question.id && q.answer !== question.answer);
  const unique = [...new Map(pool.map(q => [q.answer, q])).values()];
  // If a category has too few unique answers, use the full database.
  const fallback = [...new Map(questions.filter(q => q.id !== question.id && q.answer !== question.answer).map(q => [q.answer, q])).values()];
  const source = unique.length >= 3 ? unique : fallback;
  for (let i = source.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1); [source[i], source[j]] = [source[j], source[i]];
  }
  const options = [question.answer, ...source.slice(0, 3).map(q => q.answer)];
  for (let i = options.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1); [options[i], options[j]] = [options[j], options[i]];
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
