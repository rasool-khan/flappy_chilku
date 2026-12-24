"use client";

import { useState, useEffect, useCallback, useRef, startTransition } from "react";
import {
  ref,
  push,
  query,
  orderByChild,
  limitToLast,
  onValue,
  runTransaction,
  type DatabaseReference,
} from "firebase/database";
import { getFirebaseDb, LEADERBOARD_PATH, UNIQUE_LEADERBOARD_PATH, X_LEADERBOARD_PATH, X_UNIQUE_LEADERBOARD_PATH } from "../lib/firebase";
import { useHydrated, useStoredValue } from "../lib/useStoredValue";
import GameCanvas from "./GameCanvas";

const TOP_SCORES = 10;
// Fetch a few extra so the earliest score wins when several tie for last place
const TOP_SCORES_FETCHED = 30;

/* ── helpers ──────────────────────────────────────────── */
function sanitize(v: string) {
  return v.replace(/[^\w -]/g, "").replace(/\s+/g, " ").trim().slice(0, 18);
}

function uniqueKey(name: string) {
  return name.toLowerCase().replace(/[.$#[\]/]/g, "_");
}

interface Entry {
  username: string;
  score: number;
  timestamp: number;
}

/* ── component ────────────────────────────────────────── */
export default function Game({ xMode, onChangeMode }: { xMode: boolean; onChangeMode: (xMode: boolean) => void }) {
  const [playerName, setPlayerName] = useStoredValue("customFlappyUsername");
  const hydrated = useHydrated();
  const [editingName, setEditingName] = useState(false);
  const [muted, setMuted] = useStoredValue("flappyMuted");
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  // null while loading
  const [leaderboard, setLeaderboard] = useState<Entry[] | null>(null);
  const [personalBest, setPersonalBest] = useState<Entry[] | null>(null);
  const readyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const lbRef = useRef<DatabaseReference | null>(null);
  const ubRef = useRef<DatabaseReference | null>(null);

  /* ── init firebase + realtime listeners ─────────────── */
  useEffect(() => {
    // Clear stale data when switching modes
    startTransition(() => {
      setLeaderboard(null);
      setPersonalBest(null);
      setLoadFailed(false);
    });
    try {
      const db = getFirebaseDb();
      lbRef.current = ref(db, xMode ? X_LEADERBOARD_PATH : LEADERBOARD_PATH);
      ubRef.current = ref(db, xMode ? X_UNIQUE_LEADERBOARD_PATH : UNIQUE_LEADERBOARD_PATH);
      readyRef.current = true;
    } catch {
      return;
    }

    const unsubs: (() => void)[] = [];

    if (lbRef.current) {
      unsubs.push(
        onValue(
          query(lbRef.current, orderByChild("score"), limitToLast(TOP_SCORES_FETCHED)),
          (snap) => {
            const entries: Entry[] = [];
            snap.forEach((child) => {
              const v = child.val();
              if (typeof v?.username === "string" && typeof v?.score === "number") {
                entries.push({ username: sanitize(v.username) || "Anonymous", score: v.score, timestamp: Number(v.timestamp || 0) });
              }
            });
            entries.sort((a, b) => b.score - a.score || a.timestamp - b.timestamp);
            setLeaderboard(entries.slice(0, TOP_SCORES));
          },
          () => setLoadFailed(true),
        ),
      );
    }

    if (ubRef.current) {
      unsubs.push(
        onValue(
          ubRef.current,
          (snap) => {
            const entries: Entry[] = [];
            snap.forEach((child) => {
              const v = child.val();
              if (typeof v?.username === "string" && typeof v?.score === "number") {
                entries.push({ username: sanitize(v.username) || "Anonymous", score: v.score, timestamp: Number(v.timestamp || 0) });
              }
            });
            entries.sort((a, b) => b.score - a.score || a.timestamp - b.timestamp);
            setPersonalBest(entries);
          },
          () => setLoadFailed(true),
        ),
      );
    }

    return () => { unsubs.forEach((u) => u()); };
  }, [xMode]);

  /* ── save username ──────────────────────────────────── */
  const saveUsername = useCallback((raw: string) => {
    const name = sanitize(raw);
    if (!name) {
      setError("Use at least one letter or number.");
      return;
    }
    setPlayerName(name);
    setEditingName(false);
    setError("");
  }, [setPlayerName]);

  /* ── submit score ───────────────────────────────────── */
  const submitScore = useCallback(
    (score: number) => {
      if (!playerName || !readyRef.current || score <= 0) return;
      setError("");
      if (lbRef.current) {
        push(lbRef.current, { username: playerName, score, timestamp: Date.now() }).catch((err) => {
          const msg = String(err?.message || err || "");
          if (msg.includes("permission") || msg.includes("PERMISSION") || msg.includes("denied")) {
            setError("The leaderboard rejected that score.");
          } else {
            setError("That score didn’t save. Check your connection.");
          }
        });
      }
      if (ubRef.current) {
        const key = uniqueKey(playerName);
        const ubPath = xMode ? X_UNIQUE_LEADERBOARD_PATH : UNIQUE_LEADERBOARD_PATH;
        const childRef = ref(getFirebaseDb(), `${ubPath}/${key}`);
        runTransaction(childRef, (cur) => {
          if (!cur || typeof cur.score !== "number" || score > cur.score) {
            return { username: playerName, score, timestamp: Date.now() };
          }
          return undefined; // not a new best, leave it alone
        }).catch(() => {});
      }
    },
    [playerName, xMode],
  );

  /* ── rank among all players, counting the run that just ended ── */
  const getRank = useCallback(
    (score: number) => {
      if (!personalBest?.length) return null;
      const key = uniqueKey(playerName);
      const others = personalBest.filter((e) => uniqueKey(e.username) !== key);
      const mine = personalBest.find((e) => uniqueKey(e.username) === key);
      const best = Math.max(score, mine?.score ?? 0);
      if (best <= 0) return null;
      return { best, rank: 1 + others.filter((e) => e.score > best).length, players: others.length + 1 };
    },
    [personalBest, playerName],
  );

  const onRequestUsername = useCallback(() => inputRef.current?.focus(), []);

  /* ── render ─────────────────────────────────────────── */
  const standing = playerName ? getRank(0) : null;
  return (
    <div className="layout">
      <div className="game-frame">
        <GameCanvas
          playerName={playerName}
          onRequestUsername={onRequestUsername}
          onScoreSubmit={submitScore}
          getRank={getRank}
          muted={muted === "true"}
          onToggleMute={() => setMuted(String(muted !== "true"))}
          xMode={xMode}
        />
        {hydrated && !playerName && (
          <div className="px-panel absolute inset-x-[8%] top-[50%] p-4">
            <NameForm label="Who’s flying?" action="Play" onSave={saveUsername} error={error} inputRef={inputRef} />
          </div>
        )}
      </div>

      <div className="side">
        <header className="flex flex-col items-center gap-3.5 min-[860px]:items-start min-[860px]:gap-5">
          <h1 className="wordmark text-[17px] min-[860px]:text-[clamp(26px,3vw,38px)]">
            Flappy <span className="min-[860px]:block">Chilku</span>
          </h1>
          <div role="group" aria-label="Game mode" className="px-edge grid grid-cols-2 w-[264px] min-[860px]:w-full">
            <button type="button" className="px-choice" aria-pressed={!xMode} onClick={() => onChangeMode(false)}>Classic</button>
            <button type="button" className="px-choice" aria-pressed={xMode} onClick={() => onChangeMode(true)}>X Mode</button>
          </div>
        </header>

        <section className="sign px-panel p-4 gap-3" aria-label="Scores">
          {hydrated && playerName && (editingName ? (
            <NameForm label="Change name" action="Save" initial={playerName} onSave={saveUsername} error={error} autoFocus />
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-2xl leading-none truncate">{playerName}</p>
                <p className="mt-1 text-xl leading-none text-[var(--muted)]">
                  {standing ? `Best ${standing.best}, #${standing.rank} of ${standing.players}` : personalBest ? "No score in this mode yet" : "\u00a0"}
                </p>
              </div>
              <button type="button" className="px-button shrink-0" onClick={() => { setError(""); setEditingName(true); }}>Change</button>
            </div>
          ))}
          {playerName && !editingName && error && <p role="alert" className="text-lg leading-tight text-[var(--danger)]">{error}</p>}
          <Leaderboard top={leaderboard} players={personalBest} failed={loadFailed} playerName={playerName} />
        </section>
      </div>
    </div>
  );
}

/* ── Name form ────────────────────────────────────────── */
function NameForm({ label, action, initial = "", error, autoFocus, inputRef, onSave }: {
  label: string;
  action: string;
  initial?: string;
  error: string;
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(name); }}>
      <label htmlFor="player-name" className="block mb-2.5 text-2xl leading-none">{label}</label>
      <div className="flex gap-3 px-[3px]">
        <input
          id="player-name"
          ref={inputRef}
          className="px-input flex-1"
          maxLength={18}
          placeholder="Your name"
          autoComplete="nickname"
          autoFocus={autoFocus}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="px-button">{action}</button>
      </div>
      {error && <p role="alert" className="mt-2.5 text-lg leading-tight text-[var(--danger)]">{error}</p>}
    </form>
  );
}

/* ── Leaderboard ──────────────────────────────────────── */
function Leaderboard({ top, players, failed, playerName }: {
  top: Entry[] | null;
  players: Entry[] | null;
  failed: boolean;
  playerName: string;
}) {
  const [tab, setTab] = useState<"runs" | "players">("runs");
  const entries = tab === "runs" ? top : players;
  const me = playerName && uniqueKey(playerName);

  return (
    <>
      <div role="group" aria-label="Leaderboard" className="px-edge mx-1 mt-1 grid grid-cols-2">
        <button type="button" className="px-choice" aria-pressed={tab === "runs"} onClick={() => setTab("runs")}>Top runs</button>
        <button type="button" className="px-choice" aria-pressed={tab === "players"} onClick={() => setTab("players")}>Top players</button>
      </div>
      {entries?.length ? (
        <ol className="scores flex-1 min-h-0" tabIndex={0} aria-label={tab === "runs" ? "Top runs" : "Top players"}>
          {entries.map((e, i) => {
            const mine = uniqueKey(e.username) === me;
            return (
              <li
                key={`${e.username}-${e.timestamp}-${i}`}
                className={`grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-2.5 px-2.5 py-1 text-[23px] leading-none ${mine ? "bg-[var(--you)]" : ""}`}
              >
                <span className="place" data-place={i + 1}>{i + 1}</span>
                <span className="truncate py-0.5">{e.username}{mine && <span className="sr-only"> (you)</span>}</span>
                <span className="font-pixel text-[13px]">{e.score}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="scores flex-1 grid place-items-center min-h-32 px-4 text-center text-xl text-[var(--muted)]">
          {failed ? "Couldn’t load scores. Refresh to try again." : entries ? "No scores yet. Set the first one." : "Loading scores…"}
        </p>
      )}
    </>
  );
}
