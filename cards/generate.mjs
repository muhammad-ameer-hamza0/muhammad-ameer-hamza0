// Draws the two profile cards as SVG files, light and dark. Run daily by
// .github/workflows/cards.yml. If GitHub's API fails, nothing is written, so
// the last good cards stay up.
import { writeFileSync } from "node:fs";

const USER = process.env.PROFILE_USER || "muhammad-ameer-hamza0";
const HERE = new URL("./", import.meta.url);
const DAY = 86_400_000;

async function graphql(query, variables, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data;
}

// Every day since the account was made, oldest first. The API gives at most
// one year per request.
async function contributionDays(token) {
  const { user } = await graphql(
    "query($login:String!){user(login:$login){createdAt}}",
    { login: USER },
    token
  );
  const days = new Map();
  const now = Date.now();
  for (let from = Date.parse(user.createdAt); from <= now; from += 365 * DAY) {
    const to = Math.min(from + 365 * DAY - 1000, now);
    const data = await graphql(
      `query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){
        contributionsCollection(from:$from,to:$to){contributionCalendar{
          weeks{contributionDays{date contributionCount}}}}}}`,
      { login: USER, from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      token
    );
    for (const week of data.user.contributionsCollection.contributionCalendar.weeks) {
      for (const day of week.contributionDays) days.set(day.date, day.contributionCount);
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count }));
}

async function lastYearTotal(token) {
  const data = await graphql(
    "query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{totalContributions}}}}",
    { login: USER },
    token
  );
  return data.user.contributionsCollection.contributionCalendar.totalContributions;
}

export function streaks(days) {
  let longest = 0;
  let run = 0;
  for (const { count } of days) {
    run = count ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // A day with nothing yet doesn't end the streak until it's over.
  let i = days.length - 1;
  if (i >= 0 && !days[i].count) i--;
  let current = 0;
  while (i >= 0 && days[i].count) {
    current++;
    i--;
  }
  return { current, longest };
}

async function languageBytes(token) {
  const bytes = {};
  let cursor = null;
  do {
    const { viewer } = await graphql(
      `query($cursor:String){viewer{login repositories(first:50,after:$cursor,ownerAffiliations:OWNER,isFork:false){
        pageInfo{hasNextPage endCursor}
        nodes{languages(first:20){edges{size node{name}}}}}}}`,
      { cursor },
      token
    );
    if (viewer.login.toLowerCase() !== USER.toLowerCase()) {
      throw new Error(`LANGUAGES_TOKEN belongs to ${viewer.login}, not ${USER}`);
    }
    for (const repo of viewer.repositories.nodes) {
      for (const { size, node } of repo.languages.edges) {
        bytes[node.name] = (bytes[node.name] ?? 0) + size;
      }
    }
    cursor = viewer.repositories.pageInfo.hasNextPage ? viewer.repositories.pageInfo.endCursor : null;
  } while (cursor);
  return bytes;
}

const THEMES = {
  light: {
    surface: "#ffffff", border: "#d1d9e0", ink: "#1f2328", muted: "#59636e",
    other: "#8c959f", series: ["#257de0", "#f47230", "#00b894", "#f2a600"],
  },
  dark: {
    surface: "#0d1117", border: "#3d444d", ink: "#f0f6fc", muted: "#9198a1",
    other: "#6e7681", series: ["#338ced", "#e76624", "#00a888", "#d28e05"],
  },
};
// A fixed order, so a language keeps its colour when the shares change.
// Anything not listed counts as "Other".
const LANGUAGES = ["JavaScript", "Python", "TypeScript", "CSS"];
const W = 410;
const H = 176;
const PAD = 20;

function card(t, title, label, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}" font-family="system-ui, -apple-system, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif">
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="6" fill="${t.surface}" stroke="${t.border}"/>
  <text x="${PAD}" y="33" font-size="14" font-weight="600" fill="${t.ink}">${title}</text>
${body}
</svg>
`;
}

function activityCard(t, s) {
  const plural = (n) => `${n.toLocaleString("en-US")} day${n === 1 ? "" : "s"}`;
  const cells = [
    ["Contributions, last year", s.year.toLocaleString("en-US")],
    [`Contributions since ${s.since}`, s.total.toLocaleString("en-US")],
    ["Current streak", plural(s.current)],
    ["Longest streak", plural(s.longest)],
  ];
  const body = cells
    .map(([name, value], i) => {
      const x = PAD + (i % 2) * 190;
      const y = i < 2 ? 72 : 130;
      return `  <text x="${x}" y="${y}" font-size="24" font-weight="600" fill="${t.ink}">${value}</text>
  <text x="${x}" y="${y + 19}" font-size="12" fill="${t.muted}">${name}</text>`;
    })
    .join("\n");
  return card(t, "GitHub activity", cells.map((c) => c.join(": ")).join("; "), body);
}

// Whole percentages that always add up to 100.
export function shares(bytes) {
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  if (!total) throw new Error("no language data");
  const rows = LANGUAGES.map((name) => ({ name, exact: (100 * (bytes[name] ?? 0)) / total }));
  rows.push({ name: "Other", exact: 100 - rows.reduce((a, r) => a + r.exact, 0) });
  rows.forEach((r) => (r.percent = Math.floor(r.exact)));
  const left = 100 - rows.reduce((a, r) => a + r.percent, 0);
  [...rows]
    .sort((a, b) => b.exact - b.percent - (a.exact - a.percent))
    .slice(0, left)
    .forEach((r) => r.percent++);
  return rows;
}

function languagesCard(t, rows) {
  const shown = rows
    .map((r, i) => ({ ...r, colour: t.series[i] ?? t.other }))
    .filter((r) => r.percent > 0);
  const gap = 2;
  const width = W - 2 * PAD - gap * (shown.length - 1);
  let x = PAD;
  const bar = shown.map((r) => {
    const w = (width * r.percent) / 100;
    r.inBar = w >= 40;
    const ink = r.name === "CSS" ? "#0b0b0b" : "#ffffff";
    const part =
      `  <rect x="${x.toFixed(1)}" y="54" width="${w.toFixed(1)}" height="28" rx="${Math.min(4, w / 2).toFixed(1)}" fill="${r.colour}"/>` +
      (r.inBar
        ? `\n  <text x="${(x + 9).toFixed(1)}" y="72.5" font-size="12" font-weight="600" fill="${ink}">${r.percent}%</text>`
        : "");
    x += w + gap;
    return part;
  });
  const legend = shown.map((r, i) => {
    const lx = PAD + (i % 3) * 126;
    const ly = i < 3 ? 112 : 140;
    return `  <circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${r.colour}"/>
  <text x="${lx + 17}" y="${ly}" font-size="12" fill="${t.muted}">${r.name}${r.inBar ? "" : ` ${r.percent}%`}</text>`;
  });
  const label = `Languages in my repositories: ${shown.map((r) => `${r.name} ${r.percent}%`).join(", ")}`;
  return card(t, "Languages in my repositories", label, [...bar, ...legend].join("\n"));
}

const save = (name, draw) => {
  for (const [mode, theme] of Object.entries(THEMES)) {
    writeFileSync(new URL(`${name}-${mode}.svg`, HERE), draw(theme));
  }
};

const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error("GITHUB_TOKEN is not set");
const days = await contributionDays(token);
const activity = {
  year: await lastYearTotal(token),
  total: days.reduce((sum, d) => sum + d.count, 0),
  since: days[0].date.slice(0, 4),
  ...streaks(days),
};
save("activity", (t) => activityCard(t, activity));
console.log("activity", activity);

// Needs its own token, because the workflow's can't see private repositories.
if (process.env.LANGUAGES_TOKEN) {
  const rows = shares(await languageBytes(process.env.LANGUAGES_TOKEN));
  save("languages", (t) => languagesCard(t, rows));
  console.log("languages", rows.map((r) => `${r.name} ${r.percent}%`).join(", "));
} else {
  console.log("languages: LANGUAGES_TOKEN is not set, keeping the current card");
}
