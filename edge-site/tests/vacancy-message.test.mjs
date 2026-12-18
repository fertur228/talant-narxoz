import assert from "node:assert/strict";
import test from "node:test";
import {parseVacancyMessage} from "../../jobs/static/jobs/vacancy-message.mjs";

const ads = [
  `🚀 Oki is hiring a UGC Lead in Astana

Could you turn a cold DM into a creator’s first video, then get them excited to make ten more? Come build the creator network that could bring Oki its next million users.

Oki is an AI language-learning app with 1M+ downloads. Our summer campaigns generated 500M+ views and brought in 300K+ downloads. We’ve already found formats that bring in users. Now we’re taking them to new markets.

You’ll work directly with founder Alidar Kuchukov and own the creator pipeline from first DM to repeat publishing. You’ll spot promising creators, pitch them on Oki, help them fix a weak hook, and track who actually posts again.

We’re looking for someone with around two years in sales, recruiting, team leadership, or UGC. Bring a story about someone you won over or helped get better, and tell us what changed. If you can break down why a TikTok made you stop scrolling, even better.

📍 Astana · Full-time · In person from day one · Planned six-day schedule
💸 $1,000–$1,500/month base + uncapped performance bonuses + stock options
👇 Apply directly through the form in English. It takes about 10 minutes. Everyone who completes it gets a free Oki subscription for language learning.
[https://forms.gle/V6sPERHh2QW7hGSq6](https://forms.gle/V6sPERHh2QW7hGSq6)`,
  `✍️ Oki is hiring a Social Copywriter

Can you roast Duolingo’s owl in English, Russian, and Kazakh and make it land differently in each one? We want to read your drafts.

Oki is an AI language-learning app with 1M+ downloads. We’ve outranked Duolingo in the App Store charts in 10 countries, and our summer campaigns generated 500M+ views.

You’ll work directly with founder Alidar Kuchukov and help shape Oki’s voice across Threads, Reddit, X, LinkedIn, Telegram, and Discord. You’ll write posts people screenshot, jump into threads where Oki has something funny or useful to say, and give creators a fresh brief every week.

You write fluently in English, Russian, and Kazakh, know what lands in a Reddit thread versus a LinkedIn post, and can switch from banter to a thoughtful reply when someone has a real complaint. Bring a post, meme, or comment that sounds like you. Personal projects count.

💸 $500/month + uncapped bonuses

💻 Remote, part-time to start · About 4.5 hours per workday, plus a weekly creator brief. We plan to move to full-time, in-person work later. Almaty or Astana preferred.

👇 Apply directly through the form. It takes up to 15 minutes. Everyone who completes it gets a free Oki subscription for language learning.
[https://forms.gle/7wpnHxibNwAfrQ8H9](https://forms.gle/7wpnHxibNwAfrQ8H9)`,
  `🎬 Oki is hiring a Creative Director in Astana

Your first creative brief? Roast Duolingo’s owl so well that people send it to their group chats. Think Aviasales’ sense of humor with MrBeast-level ambition.

Oki is an AI language-learning app with 1M+ downloads. We’ve outranked Duolingo in the App Store charts in 10 countries, and our summer campaigns generated 500M+ views.

You’ll work directly with founder Alidar Kuchukov and shape how Oki shows up on TikTok, Reels, and Shorts. You’ll pitch campaigns, write scripts, get hands-on with shoots and AI animation, and turn winning ideas into recurring formats.

We’re looking for someone who can write a punchline, make the video, and explain why people shared it. Strong English and hands-on experience with AI tools like Higgsfield or Claude matter. Bring links to work you’re proud of.

📍 Astana · Full-time · In person
💸 $1,000/month base + performance bonuses · 0.5–2% in stock options can be discussed separately
👇 Apply directly through the form. It takes about 15 minutes. Everyone who completes it gets a free Oki subscription for language learning.
[https://docs.google.com/forms/d/e/1FAIpQLScGmEgjfHgueAg3amXN6UrMsGvnIovo4t7ioyKneOdLkpm6fw/viewform](https://docs.google.com/forms/d/e/1FAIpQLScGmEgjfHgueAg3amXN6UrMsGvnIovo4t7ioyKneOdLkpm6fw/viewform)`,
];

test("extracts each Oki role separately with its own application and compensation", () => {
  const note = "Йо, как ты? Можешь, пожалуйста, закинуть в универские чатики/каналы? Если от тебя кандидат придёт и я трудоустрою его, 100$ с меня и должок.";
  const source = [...ads, note].join("\n\n");
  const actual = parseVacancyMessage(source);
  assert.deepEqual(actual.map(ad => ad.values.title), ["UGC Lead", "Social Copywriter", "Creative Director"]);
  const [ugc, writer, director] = actual.map(ad => ad.values);
  for (const [i, ad] of actual.entries()) {
    assert.deepEqual(parseVacancyMessage(ads[i]), [ad]);
    assert.equal(ad.ambiguousContact, false);
    assert.equal(ad.values.employer, "Oki");
    assert.match(ad.values.company_about, /1M\+ downloads/);
    assert.match(ad.values.tasks, /You’ll work/);
    assert.ok(ad.values.intro && ad.values.requirements);
    assert.equal(ad.values.channel, "form");
    assert.doesNotMatch(JSON.stringify(ad), /чатики|должок|100\$/);
  }
  assert.equal(ugc.salary, "$1,000–$1,500/month base");
  assert.equal(ugc.city, "Astana");
  assert.equal(ugc.work_format, "office");
  assert.equal(ugc.employment, "full");
  assert.match(ugc.conditions, /Planned six-day schedule/);
  assert.match(ugc.conditions, /uncapped performance bonuses \+ stock options/);
  assert.match(ugc.application_notes, /in English.*10 minutes/);
  assert.equal(ugc.destination, "https://forms.gle/V6sPERHh2QW7hGSq6");
  assert.equal(writer.salary, "$500/month");
  assert.equal(writer.city, undefined);
  assert.equal(writer.employment, "part");
  assert.equal(writer.work_format, "remote");
  assert.match(writer.conditions, /4\.5 hours/);
  assert.match(writer.conditions, /Almaty or Astana preferred/);
  assert.match(writer.requirements, /English, Russian, and Kazakh/);
  assert.equal(writer.destination, "https://forms.gle/7wpnHxibNwAfrQ8H9");
  assert.equal(director.salary, "$1,000/month base");
  assert.equal(director.city, "Astana");
  assert.match(director.conditions, /0\.5–2% in stock options can be discussed separately/);
  assert.match(director.application_notes, /about 15 minutes/);
  assert.equal(director.destination, "https://docs.google.com/forms/d/e/1FAIpQLScGmEgjfHgueAg3amXN6UrMsGvnIovo4t7ioyKneOdLkpm6fw/viewform");
});

test("supports labelled Russian fields, multiline tasks and explicit application channels", () => {
  const ad = `Стажёр-аналитик
Компания: Пример
Задачи:
• Готовить отчёты
• Проверять данные
Требования: SQL
Условия: Удалённо, частичная занятость
Как откликнуться:
`;
  for (const [dest, channel] of [["hr@example.kz","email"], ["@example_jobs","telegram"], ["https://example.kz/apply","form"]]) {
    const [{values}] = parseVacancyMessage(ad + dest);
    assert.equal(values.kind, "internship");
    assert.equal(values.employer, "Пример");
    assert.equal(values.tasks, "• Готовить отчёты\n• Проверять данные");
    assert.equal(values.requirements, "SQL");
    assert.equal(values.work_format, "remote");
    assert.equal(values.employment, "part");
    assert.equal(values.destination, dest);
    assert.equal(values.channel, channel);
  }
});

test("asks for a choice between competing contacts and skips a private trailing message", () => {
  const [{values, ambiguousContact}] = parseVacancyMessage("Вакансия: Менеджер\nОтклик: напишите на jobs@example.kz или @company_jobs\nЙо, как ты?\nУсловия: награда за рекомендацию");
  assert.equal(ambiguousContact, true);
  assert.equal(values.channel, undefined);
  assert.equal(values.conditions, undefined);
  assert.doesNotMatch(JSON.stringify(values), /рекомендацию|как ты/);
});

test("unrecognised prose produces no suggestions and oversized content requires manual editing", () => {
  assert.deepEqual(parseVacancyMessage(""), []);
  assert.deepEqual(parseVacancyMessage("Здравствуйте! Можете переслать это в университет?"), []);
  const [large] = parseVacancyMessage("Вакансия: Редактор\nО роли: " + "я".repeat(1201));
  assert.deepEqual(large.oversized, ["intro"]);
  assert.equal(large.values.intro, undefined);
});

test("a link to a company site isn't the application when a dedicated address follows", () => {
  const [{values}] = parseVacancyMessage("Acme is hiring a Designer\nAbout us: https://example.org\nHow to apply: jobs@example.org");
  assert.equal(values.destination, "jobs@example.org");
  assert.equal(values.company_about, "https://example.org");
});

test("keeps uncategorised trailing prose for manual review", () => {
  const [{values, omitted}] = parseVacancyMessage("Вакансия: Аналитик\nГород: Алматы\nЗарплата: 300 000 ₸\n\nБонус тебе за рекомендацию обсудим отдельно.");
  assert.equal(values.salary, "300 000 ₸");
  assert.equal(omitted, true);
  assert.doesNotMatch(JSON.stringify(values), /за рекомендацию/);
});

test("clips a private handoff even on the same line as a form or Telegram link", () => {
  const privateSuffix = " — Йо, как ты? Можешь, пожалуйста, закинуть в универские чатики? 100$ с меня и должок.";
  for (const [link, channel, destination] of [
    ["[Заполнить анкету](https://forms.gle/test)", "form", "https://forms.gle/test"],
    ["[Написать в Telegram](https://t.me/oki_jobs)", "telegram", "https://t.me/oki_jobs"],
    ["t.me/oki_jobs", "telegram", "https://t.me/oki_jobs"],
    ["@oki_jobs", "telegram", "@oki_jobs"],
  ]) {
    const [{values}] = parseVacancyMessage("Вакансия: Дизайнер\nЗадачи: Делать макеты\n" + link + privateSuffix + "\nМожет, в сторис закинешь?");
    assert.equal(values.destination, destination);
    assert.equal(values.channel, channel);
    assert.equal(values.tasks, "Делать макеты");
    assert.doesNotMatch(JSON.stringify(values), /чатики|100\$|Йо|сторис|должок/);
  }
});
