import "dotenv/config";
import express from "express";
import http from "http";
import { Server } from "socket.io";
import OpenAI from "openai";
import { randomInt } from "node:crypto";

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const makeCode = () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
};

const publicRoom = (room) => ({
  code: room.code,
  hostId: room.hostId,
  status: room.status,
  settings: room.settings,
  topic: room.topic,
  players: [...room.players.values()].map(p => ({
    id: p.id, name: p.name, score: p.score, connected: p.connected
  })),
  questionIndex: room.questionIndex,
  totalQuestions: room.questions?.length || room.settings.questionCount || 0,
  currentQuestion: room.status === "playing" && room.currentQuestion
    ? {
        number: room.questionIndex + 1,
        text: room.currentQuestion.text,
        options: room.currentQuestion.options,
        deadline: room.deadline,
        answeredCount: room.answers.size,
        playerCount: room.players.size
      }
    : null,
  answerState: room.status === "playing"
    ? {
        answeredCount: room.answers.size,
        playerCount: room.players.size,
        myAnswer: null
      }
    : null,
  leaderboard: [...room.players.values()]
    .map(p => ({ name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score)
});

function emitRoom(room) {
  io.to(room.code).emit("room:update", publicRoom(room));
  for (const player of room.players.values()) {
    if (player.connected) {
      io.to(player.id).emit("room:private", {
        code: room.code,
        myAnswer: room.answers.get(player.id)?.choice ?? null,
        hasAnswered: room.answers.has(player.id)
      });
    }
  }
}

function clearTimer(room) {
  if (room.timer) clearTimeout(room.timer);
  room.timer = null;
}

function beginQuestion(room) {
  clearTimer(room);
  if (room.questionIndex >= room.questions.length) {
    room.status = "finished";
    room.currentQuestion = null;
    room.deadline = null;
    emitRoom(room);
    io.to(room.code).emit("game:finished", publicRoom(room));
    return;
  }
  room.status = "playing";
  room.answers = new Map();
  room.questionRevealed = false;
  room.currentQuestion = room.questions[room.questionIndex];
  room.deadline = Date.now() + room.settings.seconds * 1000;
  emitRoom(room);
  room.timer = setTimeout(() => revealQuestion(room), room.settings.seconds * 1000);
}

function revealQuestion(room) {
  if (!room || room.status !== "playing" || room.questionRevealed) return;
  clearTimer(room);
  room.questionRevealed = true;
  const q = room.currentQuestion;
  for (const player of room.players.values()) {
    const answer = room.answers.get(player.id);
    const correct = answer?.choice === q.correctIndex;
    if (correct) {
      const remaining = answer ? Math.max(0, room.deadline - answer.at) : 0;
      const speedBonus = Math.floor((remaining / (room.settings.seconds * 1000)) * 300);
      player.score += 100 + speedBonus;
    }
  }
  emitRoom(room);
  io.to(room.code).emit("question:result", {
    number: room.questionIndex + 1,
    correctIndex: q.correctIndex,
    explanation: q.explanation || "",
    answers: [...room.players.values()].map(p => {
      const a = room.answers.get(p.id);
      return { playerId: p.id, playerName: p.name, choice: a?.choice ?? null,
        correct: a?.choice === q.correctIndex };
    }),
    leaderboard: [...room.players.values()]
      .map(p => ({ name: p.name, score: p.score }))
      .sort((a, b) => b.score - a.score)
  });
}

async function generateQuestions(topic, count) {
  if (!openai) throw new Error("На сервере не задан OPENAI_API_KEY. Добавьте ключ в файл .env.");
  const prompt = `Создай ${count} качественных вопросов для дружеской викторины на тему: "${topic}".
Требования: вопросы должны быть интересными, не банальными и достаточно сложными; ровно 4 правдоподобных варианта ответа; только один верный ответ; избегай двусмысленностей.
Верни только JSON в формате:
{"questions":[{"text":"Вопрос","options":["A","B","C","D"],"correctIndex":0,"explanation":"Краткое объяснение"}]}
correctIndex — индекс верного варианта от 0 до 3. Язык — русский.`;
  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0.85,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: "Ты профессиональный автор сложных, точных и честных квиз-вопросов. Не добавляй ничего вне JSON." },
      { role: "user", content: prompt }
    ]
  });
  const parsed = JSON.parse(completion.choices[0].message.content);
  const questions = parsed.questions;
  if (!Array.isArray(questions) || questions.length !== count) {
    throw new Error("ИИ вернул неправильное количество вопросов. Попробуйте ещё раз.");
  }
  return questions.map((q, i) => {
    if (typeof q.text !== "string" || !Array.isArray(q.options) || q.options.length !== 4 ||
        !Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) {
      throw new Error(`Вопрос ${i + 1} имеет неправильный формат. Попробуйте ещё раз.`);
    }
    return {
      text: q.text,
      options: q.options.map(String),
      correctIndex: q.correctIndex,
      explanation: String(q.explanation || "")
    };
  });
}

io.on("connection", socket => {
  socket.on("room:create", ({ name }, callback = () => {}) => {
    const playerName = String(name || "").trim().slice(0, 18);
    if (!playerName) return callback({ error: "Введите своё имя." });
    const code = makeCode();
    const room = {
      code, hostId: socket.id, status: "lobby",
      topic: "", settings: { seconds: 20, questionCount: 10 },
      players: new Map([[socket.id, { id: socket.id, name: playerName, score: 0, connected: true }]]),
      questions: [], questionIndex: -1, currentQuestion: null,
      answers: new Map(), deadline: null, timer: null, questionRevealed: false
    };
    rooms.set(code, room);
    socket.join(code);
    callback({ room: publicRoom(room), playerId: socket.id });
    emitRoom(room);
  });

  socket.on("room:join", ({ code, name }, callback = () => {}) => {
    const roomCode = String(code || "").trim().toUpperCase();
    const room = rooms.get(roomCode);
    const playerName = String(name || "").trim().slice(0, 18);
    if (!playerName) return callback({ error: "Введите своё имя." });
    if (!room) return callback({ error: "Комната не найдена. Проверьте код." });
    if (room.status !== "lobby") return callback({ error: "Игра уже началась." });
    if (room.players.size >= 10) return callback({ error: "В комнате уже 10 игроков." });
    const duplicate = [...room.players.values()].some(p => p.name.toLowerCase() === playerName.toLowerCase());
    if (duplicate) return callback({ error: "Это имя уже занято в комнате." });
    room.players.set(socket.id, { id: socket.id, name: playerName, score: 0, connected: true });
    socket.join(room.code);
    callback({ room: publicRoom(room), playerId: socket.id });
    emitRoom(room);
  });

  socket.on("room:settings", ({ code, topic, seconds, questionCount }) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || room.hostId !== socket.id || room.status !== "lobby") return;
    const cleanTopic = String(topic || "").trim().slice(0, 400);
    if (cleanTopic) room.topic = cleanTopic;
    if ([10, 20, 30].includes(Number(seconds))) room.settings.seconds = Number(seconds);
    if ([5, 10, 15, 20].includes(Number(questionCount))) room.settings.questionCount = Number(questionCount);
    emitRoom(room);
  });

  socket.on("game:start", async ({ code }) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || room.hostId !== socket.id || room.status !== "lobby") return;
    if (room.players.size < 2) {
      socket.emit("notice", "Для начала игры нужен хотя бы один друг в комнате.");
      return;
    }
    if (!room.topic.trim()) {
      socket.emit("notice", "Сначала придумайте тему викторины.");
      return;
    }
    room.status = "generating";
    emitRoom(room);
    io.to(room.code).emit("game:generating");
    try {
      room.questions = await generateQuestions(room.topic, room.settings.questionCount);
      room.questionIndex = 0;
      for (const p of room.players.values()) p.score = 0;
      beginQuestion(room);
    } catch (error) {
      room.status = "lobby";
      emitRoom(room);
      io.to(room.code).emit("notice", error.message || "Не удалось создать вопросы.");
    }
  });

  socket.on("answer:submit", ({ code, choice }) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || room.status !== "playing" || room.questionRevealed) return;
    if (!room.players.has(socket.id) || room.answers.has(socket.id)) return;
    const selected = Number(choice);
    if (!Number.isInteger(selected) || selected < 0 || selected > 3) return;
    if (Date.now() > room.deadline) return;
    room.answers.set(socket.id, { choice: selected, at: Date.now() });
    emitRoom(room);
    if (room.answers.size === room.players.size) revealQuestion(room);
  });

  socket.on("game:next", ({ code }) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || room.hostId !== socket.id || room.status !== "playing" || !room.questionRevealed) return;
    room.questionIndex += 1;
    beginQuestion(room);
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms) {
      const player = room.players.get(socket.id);
      if (!player) continue;
      if (room.status === "lobby") {
        room.players.delete(socket.id);
        if (room.hostId === socket.id) {
          const next = room.players.values().next().value;
          if (next) room.hostId = next.id;
          else { rooms.delete(code); continue; }
        }
      } else {
        player.connected = false;
        if (room.status === "playing" && !room.questionRevealed && room.answers.size === room.players.size) {
          revealQuestion(room);
        }
      }
      emitRoom(room);
    }
  });
});

server.listen(PORT, () => console.log(`QUIZ ROOM is running at http://localhost:${PORT}`));
