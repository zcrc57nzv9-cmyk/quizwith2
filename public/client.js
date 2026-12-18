
const socket = io();
const $ = id => document.getElementById(id);
const screens = ["home-screen","lobby-screen","game-screen","finished-screen"];
let currentRoom = null, selectedTime = 20, timerInterval = null, toastTimer = null, myAnswer = null, renderedQuestionKey = null;
const letters = ["А","Б","В","Г"];
function showScreen(id){screens.forEach(s=>$(s).classList.toggle("hidden",s!==id));}
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2400);}
function setError(id,msg){$(id).textContent=msg||"";}
function emitAck(event,data){return new Promise(resolve=>socket.emit(event,data,resolve));}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function nameValue(){return $("player-name").value.trim();}
function renderPlayers(room){
  $("player-count").textContent=`${room.players.length} / 20`;
  $("players-list").innerHTML=room.players.map((p,i)=>`<div class="player-row"><div class="avatar">${escapeHtml(p.name.slice(0,1).toUpperCase())}</div><div class="player-name">${escapeHtml(p.name)}</div>${p.isHost?'<span class="host-label">ВЕДУЩИЙ</span>':''}</div>`).join("");
  const isHost=room.hostId===socket.id;
  $("start-btn").classList.toggle("hidden",!isHost);
  $("time-options").classList.toggle("hidden",!isHost);
  $("lobby-hint").textContent=isHost?(room.players.length<2?"Для старта нужно минимум 2 игрока":"Все готовы? Можно начинать!"):"Ждём, пока ведущий начнёт игру…";
  $("start-btn").disabled=room.players.length<2;
  if(!isHost) $("start-btn").classList.add("hidden");
}
function renderScoreboard(players){
  const sorted=[...players].sort((a,b)=>b.score-a.score);
  $("scoreboard-list").innerHTML=sorted.map((p,i)=>`<div class="score-row"><span class="score-rank">${i+1}.</span><span class="score-name">${escapeHtml(p.name)}</span><span class="score-points">${p.score}</span>${p.answered?'<span class="answered-dot" title="Ответил"></span>':''}</div>`).join("");
}
function stopTimer(){if(timerInterval)clearInterval(timerInterval);timerInterval=null;}
function renderQuestion(room){
  stopTimer();myAnswer=null;
  $("game-room-code").textContent=room.code;
  $("question-count").textContent=`ВОПРОС ${room.questionNumber} / 10`;
  $("progress-bar").style.width=`${room.questionNumber*10}%`;
  $("question-text").textContent=room.question.question;
  $("timer-label").textContent=`${room.timeLimit} сек`;
  $("timer-bar").style.width="100%";
  $("answer-status").textContent="Выбери один вариант ответа";
  $("reveal-box").classList.add("hidden");
  $("answers-grid").innerHTML=room.question.options.map((opt,i)=>`<button class="answer-btn" data-answer="${escapeHtml(opt)}"><span class="answer-letter">${letters[i]}</span><span>${escapeHtml(opt)}</span></button>`).join("");
  document.querySelectorAll(".answer-btn").forEach(btn=>btn.addEventListener("click",()=>submitAnswer(btn.dataset.answer,btn)));
  const tick=()=>{
    const left=Math.max(0,room.deadline-Date.now());
    $("timer-label").textContent=`${Math.ceil(left/1000)} сек`;
    $("timer-bar").style.width=`${Math.max(0,left/(room.timeLimit*1000)*100)}%`;
    if(left<=0)stopTimer();
  };
  tick();timerInterval=setInterval(tick,100);
}
async function submitAnswer(answer,button){
  if(myAnswer!==null)return;
  myAnswer=answer;
  document.querySelectorAll(".answer-btn").forEach(b=>b.disabled=true);
  const result=await emitAck("game:answer",{answer});
  if(!result?.ok){$("answer-status").textContent=result?.error||"Не удалось отправить ответ";return;}
  $("answer-status").textContent=result.correct?"Ответ принят! Отличная работа.":"Ответ принят. Ждём остальных…";
  if(button)button.classList.add("chosen");
}
function renderReveal(room){
  stopTimer();
  const correct=room.reveal.correctAnswer;
  document.querySelectorAll(".answer-btn").forEach(btn=>{
    btn.disabled=true;
    if(btn.dataset.answer===correct)btn.classList.add("correct");
    else if(btn.dataset.answer===myAnswer)btn.classList.add("wrong");
  });
  const mine=room.reveal.results.find(p=>p.id===socket.id);
  $("answer-status").textContent=mine?.answered?"Раунд завершён — смотри правильный ответ!":"Время вышло — в следующий раз получится!";
  $("reveal-box").innerHTML=`<b>Правильный ответ:</b> ${escapeHtml(correct)}`;
  $("reveal-box").classList.remove("hidden");
}
function renderFinished(room){
  stopTimer();
  const sorted=[...room.players].sort((a,b)=>b.score-a.score);
  const winner=sorted[0];
  $("winner-block").innerHTML=winner?`<div class="winner-card"><div class="winner-crown">👑</div><div class="winner-name">${escapeHtml(winner.name)}</div><div class="winner-score">${winner.score} очков · ПОБЕДИТЕЛЬ</div></div>`:'<div class="winner-card">Игра завершена</div>';
  $("final-list").innerHTML=sorted.map((p,i)=>`<div class="final-row"><span class="final-place">${["🥇","🥈","🥉"][i]||`${i+1}.`}</span><span class="final-player">${escapeHtml(p.name)}</span><span class="final-score">${p.score} очков</span></div>`).join("");
  showScreen("finished-screen");
}
$("create-btn").addEventListener("click",async()=>{
  setError("home-error","");
  const res=await emitAck("room:create",{name:nameValue(),timeLimit:selectedTime});
  if(!res?.ok){setError("home-error",res?.error||"Не удалось создать комнату.");return;}
  currentRoom=res.room; $("room-code").textContent=currentRoom.code;showScreen("lobby-screen");renderPlayers(currentRoom);
});
$("join-btn").addEventListener("click",async()=>{
  setError("home-error","");
  const res=await emitAck("room:join",{name:nameValue(),code:$("room-code-input").value});
  if(!res?.ok){setError("home-error",res?.error||"Не удалось войти.");return;}
  currentRoom=res.room;$("room-code").textContent=currentRoom.code;showScreen("lobby-screen");renderPlayers(currentRoom);
});
$("room-code-input").addEventListener("input",e=>e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,""));
$("time-options").addEventListener("click",e=>{
  const btn=e.target.closest("[data-time]");if(!btn)return;
  selectedTime=Number(btn.dataset.time);
  document.querySelectorAll(".time-option").forEach(b=>b.classList.toggle("selected",b===btn));
});
$("start-btn").addEventListener("click",async()=>{
  const res=await emitAck("game:start",{timeLimit:selectedTime});
  if(!res?.ok)toast(res?.error||"Не удалось начать игру.");
});
$("copy-code-btn").addEventListener("click",async()=>{
  try{await navigator.clipboard.writeText($("room-code").textContent);toast("Код скопирован!");}
  catch{toast("Код комнаты: "+$("room-code").textContent);}
});
$("leave-lobby-btn").addEventListener("click",()=>{socket.emit("room:leave");currentRoom=null;renderedQuestionKey=null;showScreen("home-screen");});
$("new-game-btn").addEventListener("click",()=>{currentRoom=null;renderedQuestionKey=null;showScreen("home-screen");});
socket.on("room:update",room=>{
  currentRoom=room;
  if(room.phase==="lobby"){
    $("room-code").textContent=room.code;renderPlayers(room);showScreen("lobby-screen");
  }else if(room.phase==="question"){
    showScreen("game-screen");
    const questionKey = `${room.code}:${room.questionNumber}`;
    if(renderedQuestionKey !== questionKey){
      renderedQuestionKey = questionKey;
      renderQuestion(room);
    }
    renderScoreboard(room.players);
  }else if(room.phase==="reveal"){
    showScreen("game-screen");
    if(renderedQuestionKey !== `${room.code}:reveal:${room.questionNumber}`){
      renderedQuestionKey = `${room.code}:reveal:${room.questionNumber}`;
      renderReveal(room);
    }
    renderScoreboard(room.players);
  }else if(room.phase==="finished"){
    renderFinished(room);
  }
});
socket.on("connect",()=>{});
socket.on("disconnect",()=>toast("Соединение потеряно. Пытаемся подключиться…"));
