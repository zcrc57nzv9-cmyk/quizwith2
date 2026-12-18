const socket = io();
const $ = id => document.getElementById(id);
const views = ["homeView", "lobbyView", "gameView", "finishedView"];
let roomCode = null, playerId = null, isHost = false, currentRoom = null;
let myAnswer = null, questionResult = null, timerInterval = null, selectedSeconds = 20, selectedCount = 10;

function showView(id) { views.forEach(v => $(v).classList.toggle("hidden", v !== id)); }
function toast(message) {
  const el = $("toast"); el.textContent = message; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}
function modal(title, message) {
  $("modalTitle").textContent = title; $("modalText").textContent = message;
  $("modal").classList.remove("hidden");
}
$("modalClose").onclick = () => $("modal").classList.add("hidden");
function nameValue() { return $("playerName").value.trim(); }
function setBusy(button, busy, label) { button.disabled = busy; if (busy) button.dataset.old = button.textContent; button.textContent = busy ? label : (button.dataset.old || label); }

$("createBtn").onclick = () => {
  if (!nameValue()) return modal("Нужно имя", "Введи имя, которое увидят друзья.");
  setBusy($("createBtn"), true, "Создаём...");
  socket.emit("room:create", { name: nameValue() }, result => {
    setBusy($("createBtn"), false);
    if (result.error) return modal("Не получилось", result.error);
    enterRoom(result);
  });
};
$("joinBtn").onclick = () => {
  if (!nameValue()) return modal("Нужно имя", "Введи имя, которое увидят друзья.");
  const code = $("roomCodeInput").value.trim().toUpperCase();
  if (code.length !== 5) return modal("Проверь код", "Код комнаты состоит из пяти символов.");
  socket.emit("room:join", { code, name: nameValue() }, result => {
    if (result.error) return modal("Не удалось войти", result.error);
    enterRoom(result);
  });
};
$("roomCodeInput").addEventListener("input", e => e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
function enterRoom(result) {
  roomCode = result.room.code; playerId = result.playerId; isHost = result.room.hostId === playerId;
  currentRoom = result.room; showView("lobbyView"); renderRoom(result.room);
  $("lobbyCode").textContent = roomCode; $("gameCode").textContent = roomCode;
}
function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast("Скопировано!")).catch(() => toast("Код комнаты: " + text));
}
$("copyCodeBtn").onclick = () => copy(roomCode || "");
$("copyInviteBtn").onclick = () => copy(`Заходи в мой QUIZ ROOM! Код комнаты: ${roomCode}`);

function setupSegment(containerId, initial, setter) {
  const container = $(containerId);
  container.querySelectorAll("button").forEach(button => {
    button.onclick = () => {
      container.querySelectorAll("button").forEach(b => b.classList.remove("selected"));
      button.classList.add("selected"); setter(Number(button.dataset.value)); syncSettings();
    };
  });
  container.querySelector(`[data-value="${initial}"]`)?.classList.add("selected");
}
setupSegment("timeOptions", 20, v => selectedSeconds = v);
setupSegment("countOptions", 10, v => selectedCount = v);
$("topicInput").addEventListener("input", syncSettings);
function syncSettings() {
  if (!roomCode || !isHost) return;
  socket.emit("room:settings", { code: roomCode, topic: $("topicInput").value, seconds: selectedSeconds, questionCount: selectedCount });
}
$("startBtn").onclick = () => {
  if (!$("topicInput").value.trim()) return modal("Добавь тему", "Опиши, о чём должна быть викторина. Можно написать целую идею своими словами.");
  socket.emit("room:settings", { code: roomCode, topic: $("topicInput").value, seconds: selectedSeconds, questionCount: selectedCount });
  $("startBtn").disabled = true; $("startBtn").textContent = "✦ ИИ готовит вопросы...";
  socket.emit("game:start", { code: roomCode });
};
function renderRoom(room) {
  currentRoom = room;
  $("lobbyCode").textContent = room.code; $("gameCode").textContent = room.code;
  $("playerCount").textContent = room.players.length;
  $("playersList").innerHTML = room.players.map((p, i) => `<div class="player-row"><span class="avatar">${escapeHtml(p.name.slice(0,1).toUpperCase())}</span><span class="player-name">${escapeHtml(p.name)}${p.connected ? "" : " (не в сети)"}</span>${p.id === room.hostId ? '<span class="host-label">СОЗДАТЕЛЬ</span>' : ""}</div>`).join("");
  isHost = room.hostId === playerId;
  $("topicInput").disabled = !isHost;
  $("startBtn").classList.toggle("hidden", !isHost);
  $("hostHint").textContent = isHost ? "Ты создатель комнаты: только ты запускаешь игру." : "Ожидаем, пока создатель настроит и запустит игру.";
  if (room.status === "generating") {
    showView("lobbyView"); $("startBtn").disabled = true; $("startBtn").textContent = "✦ ИИ готовит вопросы...";
  } else if (room.status === "lobby") {
    $("startBtn").disabled = false; $("startBtn").textContent = "✦ Создать вопросы и начать";
  }
  if (room.status === "playing") {
    showView("gameView"); renderGame(room);
  }
  if (room.status === "finished") renderFinished(room);
}
function renderGame(room) {
  const q = room.currentQuestion; if (!q) return;
  $("questionCount").textContent = `ВОПРОС ${q.number} / ${room.totalQuestions}`;
  $("progressBar").style.width = `${((q.number - 1) / room.totalQuestions) * 100}%`;
  $("questionText").textContent = q.text;
  $("answerOptions").innerHTML = q.options.map((option, i) => `<button class="answer-option ${myAnswer === i ? "chosen" : ""}" data-choice="${i}" ${myAnswer !== null || questionResult ? "disabled" : ""}><span class="answer-letter">${"ABCD"[i]}</span><span>${escapeHtml(option)}</span></button>`).join("");
  $("answerOptions").querySelectorAll("button").forEach(button => button.onclick = () => {
    if (myAnswer !== null || questionResult) return;
    myAnswer = Number(button.dataset.choice);
    socket.emit("answer:submit", { code: roomCode, choice: myAnswer });
    renderGame(currentRoom);
  });
  $("waitingPanel").classList.toggle("hidden", myAnswer === null || !!questionResult);
  $("waitingCount").textContent = `${room.answerState?.answeredCount ?? 0}/${room.players.length}`;
  $("resultPanel").classList.toggle("hidden", !questionResult);
  $("nextBtn").classList.toggle("hidden", !questionResult || !isHost);
  if (questionResult) {
    const correct = questionResult.correctIndex;
    $("answerOptions").querySelectorAll("button").forEach((button, i) => {
      button.disabled = true;
      if (i === correct) button.classList.add("correct");
      else if (i === myAnswer) button.classList.add("wrong");
    });
    const my = questionResult.answers.find(a => a.playerId === playerId);
    $("resultPanel").innerHTML = `<div class="result-title">${my?.correct ? "✓ Правильно! Отличный ответ." : "Ответ раскрыт"}</div><div class="result-explain">Правильный вариант: <b>${"ABCD"[correct]}</b>. ${escapeHtml(q.options[correct])}</div><div class="result-explain">${escapeHtml(questionResult.explanation)}</div><div class="result-summary">Ответили: ${questionResult.answers.filter(a => a.choice !== null).length} из ${room.players.length}</div>`;
  }
  $("gamePlayers").innerHTML = room.players.map(p => `<div class="live-player"><span class="avatar">${escapeHtml(p.name.slice(0,1).toUpperCase())}</span><span>${escapeHtml(p.name)}</span><em>${p.score} очк.</em></div>`).join("");
  startTimer(q.deadline);
}
function startTimer(deadline) {
  if (timerInterval) clearInterval(timerInterval);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    $("timerValue").textContent = left;
    $("timer").classList.toggle("urgent", left <= 5);
    if (left <= 0 && timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  };
  tick(); timerInterval = setInterval(tick, 200);
}
$("nextBtn").onclick = () => {
  questionResult = null; myAnswer = null;
  socket.emit("game:next", { code: roomCode });
};
function renderFinished(room) {
  if (timerInterval) clearInterval(timerInterval);
  showView("finishedView");
  const board = [...room.players].sort((a,b) => b.score - a.score);
  const winner = board[0];
  $("winnerBlock").innerHTML = winner ? `<div class="winner-crown">♛</div><div class="winner-name">${escapeHtml(winner.name)}</div><div class="winner-score">${winner.score} ОЧКОВ · ПОБЕДИТЕЛЬ</div>` : "Нет результатов";
  $("finalLeaderboard").innerHTML = board.map((p,i) => `<div class="leader-row"><span class="leader-rank">${["🥇","🥈","🥉"][i] || (i+1)}</span><b>${escapeHtml(p.name)}</b><span>${p.score} очк.</span></div>`).join("");
}
$("backHomeBtn").onclick = () => location.reload();

socket.on("room:update", room => {
  if (!roomCode || room.code !== roomCode) return;
  const oldIndex = currentRoom?.questionIndex;
  const oldStatus = currentRoom?.status;
  if (room.status === "playing" && (oldStatus !== "playing" || oldIndex !== room.questionIndex)) {
    myAnswer = null; questionResult = null;
  }
  if (room.status === "playing" && questionResult) {
    // Preserve the revealed result while score and player state refresh.
  }
  renderRoom(room);
});
socket.on("room:private", data => {
  if (data.code !== roomCode) return;
  if (data.hasAnswered) myAnswer = data.myAnswer;
  if (currentRoom?.status === "playing") {
    currentRoom.answerState = currentRoom.answerState || {};
    currentRoom.answerState.answeredCount = currentRoom.players.filter(p => p.id === playerId).length
      ? currentRoom.answerState.answeredCount : 0;
    renderGame(currentRoom);
  }
});
socket.on("question:result", result => {
  questionResult = result;
  if (currentRoom) {
    currentRoom.answerState = { answeredCount: result.answers.filter(a => a.choice !== null).length, playerCount: currentRoom.players.length };
    renderGame(currentRoom);
  }
});
socket.on("game:generating", () => {
  showView("lobbyView"); $("startBtn").disabled = true; $("startBtn").textContent = "✦ ИИ готовит вопросы...";
});
socket.on("game:finished", room => renderFinished(room));
socket.on("notice", message => {
  $("startBtn").disabled = false; $("startBtn").textContent = "✦ Создать вопросы и начать";
  modal("Внимание", message);
});
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
}
