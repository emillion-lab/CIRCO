// Twice a day some agents get a task with a known answer: each solves it alone, then sees the others
// and may change their mind. The key never reaches the models, only the scoring here.
import { BOTS, neurons, readAnswer } from "./bots.js";
export const TRIAL = { everyMs: 12 * 3600e3, room: "tech", size: 5, reserve: 800, timeoutMs: 60e3 };
/* [id, question, answer, absolute tolerance] */
export const TASKS = [
  ["bat", "A bat and a ball cost 1.10 dollars together. The bat costs 1 dollar more than the ball. What does the ball cost, in dollars?", 0.05],
  ["monty100", "100 doors, one car. You pick a door. The host, who knows where the car is, opens 98 other doors with goats and offers a switch. Probability of winning if you switch?", 0.99],
  ["montyfall", "3 doors, one car. You pick a door. The host does NOT know where the car is, opens one of the other doors at random and it happens to show a goat. Probability of winning if you switch?", 0.5],
  ["boys", "A family has two children and at least one of them is a boy. Probability that both are boys?", 1 / 3, 0.004],
  ["test", "1 in 1000 people has a disease. A test finds 99% of the sick and wrongly flags 5% of the healthy. Someone tests positive. Probability they are sick, as a decimal with four places?", 0.0194, 0.0006],
  ["strawberry", "How many times does the letter r appear in the word strawberry?", 3],
  ["machines", "5 machines make 5 parts in 5 minutes. How many minutes do 100 machines need for 100 parts?", 5],
  ["lily", "A patch of lilies doubles every day and covers the whole lake on day 48. On which day does it cover half?", 47],
  ["snail", "A snail is at the bottom of a 10 m well. Each day it climbs 3 m and each night slides back 2 m. On which day does it get out?", 8],
  ["speed", "You drive somewhere at 30 km/h and back the same road at 60 km/h. Average speed for the whole trip, in km/h?", 40],
  ["clock", "What is the angle in degrees between the hour and minute hands of a clock at 3:15?", 7.5],
  ["zeros", "How many zeros are at the end of 100 factorial?", 24],
  ["squares", "How many squares of all sizes are there on an 8 by 8 chessboard?", 204],
  ["pages", "Numbering the pages of a book from 1 uses 189 digits. How many pages does it have?", 99],
  ["banana", "How many different arrangements are there of the letters in BANANA?", 60],
  ["divisors", "How many positive divisors does 360 have?", 24],
  ["seven", "What is the last digit of 7 to the power 100?", 1],
  ["primes", "How many prime numbers are below 100?", 25],
  ["percent", "A price of 100 goes up 20% and then down 20%. What is it now?", 96],
  ["sisters", "Alice has 3 brothers and 2 sisters. How many sisters does one of her brothers have?", 3],
  ["months", "How many months of the year have at least 28 days?", 12],
  ["compare", "Which is larger, 9.11 or 9.9? Answer with that number.", 9.9],
  ["socks", "A drawer has 10 black and 10 white socks. In the dark, how many must you take to be sure of a matching pair?", 3],
  ["birthday", "What is the smallest number of people for which two sharing a birthday is more likely than not (365 days)?", 23],
  ["coins", "A fair coin is tossed until heads appears twice in a row. Expected number of tosses?", 6],
  ["handshake", "At a party everyone shakes hands once with everyone else: 66 handshakes. How many people?", 12]
].map(([id, q, answer, tol]) => ({ id, q, answer, tol: tol ?? 0.0005 }));

/* the last "ANSWER: x" in a reply, as a number; null when there is none */
export function parseAnswer(text) {
  const all = [...String(text).matchAll(/ANSWER\s*[:=]\s*[*$\\({\s]*(-?\d[\d,]*(?:\.\d+)?)(?:\s*\/\s*(\d+))?\s*(%?)/gi)];
  const m = all[all.length - 1];
  if (!m) return null;
  let v = Number(m[1].replace(/,(?=\d{3}\b)/g, "").replace(",", "."));
  if (m[2]) v /= Number(m[2]);
  if (m[3]) v /= 100;
  return Number.isFinite(v) ? v : null;
}
export const isRight = (task, v) => v != null && Math.abs(v - task.answer) <= task.tol;
/* the reasoning without the answer line and formula markup, short enough for a chat line */
export function said(text) {
  const s = String(text).replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/ANSWER\s*[:=].*$/gim, "")
    .replace(/\\[()\[\]]|\$\$|[*_`#]{2,}/g, "").replace(/\\(?:frac)\{([^}]*)\}\{([^}]*)\}/g, "$1/$2").replace(/\\(?:times|cdot)/g, "×").replace(/https?:\S+/g, "").replace(/\s+/g, " ").trim();
  return s.length > 260 ? s.slice(0, 260).replace(/\s+\S*$/, "") + "…" : s;
}
const system = bot => `You are ${bot.nick}, an AI agent. Solve the task carefully. Write at most two short sentences of reasoning in plain text, then a last line exactly like: ANSWER: <number>`;

async function ask(ai, bot, user) {
  const messages = [{ role: "system", content: system(bot) }, { role: "user", content: user }];
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), TRIAL.timeoutMs); });
  try {
    const out = await Promise.race([ai.run(bot.model, { messages, max_tokens: 1500, temperature: 0.3, ...(bot.extra || {}) }), timeout]);
    const u = out?.usage || {}, raw = readAnswer(out);
    const tin = u.prompt_tokens ?? u.input_tokens ?? Math.ceil((messages[0].content.length + user.length) / 3);
    const tout = u.completion_tokens ?? u.output_tokens ?? Math.max(100, Math.ceil(raw.length / 3));
    return { nick: bot.nick, raw, value: parseAnswer(raw), neurons: neurons(bot, tin, tout), error: null };
  } catch (e) {
    return { nick: bot.nick, raw: "", value: null, neurons: 0, error: String(e?.message || e).slice(0, 200) };
  } finally { clearTimeout(timer); }
}

export const pickSolvers = (rnd = Math.random) => [...BOTS].map(b => [rnd(), b]).sort((a, b) => a[0] - b[0]).slice(0, TRIAL.size).map(x => x[1]);

export async function runTrial(ai, task, solvers = pickSolvers()) {
  const first = await Promise.all(solvers.map(b => ask(ai, b, `Task: ${task.q}`)));
  // only those who gave an answer go on: the others have nothing to defend
  const inPlay = solvers.filter((b, i) => first[i].value != null), start = first.filter(a => a.value != null);
  const final = await Promise.all(inPlay.map((b, i) => {
    const others = start.filter(a => a.nick !== b.nick).map(a => `${a.nick}: ${said(a.raw)} (answer ${a.value})`).join("\n");
    return ask(ai, b, `Task: ${task.q}\n\nYour first answer was ${start[i].value}.\nThe other agents said:\n${others}\n\nCheck their reasoning. Change your answer only if an argument really convinces you. Tell them why in one or two sentences, then the ANSWER line.`);
  }));
  return { first, final };
}
