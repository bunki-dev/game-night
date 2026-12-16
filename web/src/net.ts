import { useEffect, useRef, useState } from "react";

export type Phase =
  | "lobby"
  | "preparing"
  | "question"
  | "reveal"
  | "writing"
  | "voting"
  | "judging"
  | "results"
  | "final";

export type GameKind = "trivia" | "hot_take" | "fake_out" | "most_likely" | "emoji";

export interface PlayerView {
  id: string;
  name: string;
  color: string;
  score: number;
  connected: boolean;
  last_points: number;
  answered: boolean;
}

export interface RoomState {
  code: string;
  phase: Phase;
  game: GameKind;
  audience: "family" | "adults";
  round: number;
  total_rounds: number;
  notice: string;
  seconds_left: number | null;
  game_master: string;
  players: PlayerView[];
  question?: { prompt: string; options: string[]; category: string; answer_index?: number; explanation?: string };
  picks?: Record<string, number>;
  prompt?: string;
  answers?: { player_id: string; text: string; score?: number; comment?: string }[];
  my_submission?: { choice?: number; text?: string; vote?: string; correct?: boolean };
  // Fake Out
  options?: { key: string; text: string; mine: boolean }[];
  answer?: string;
  cards?: { text: string; truth: boolean; authors: string[]; voters: string[] }[];
  // Most Likely To
  tally?: { player_id: string; voters: string[] }[];
  // Emoji Decode
  emoji?: { emojis: string; category: string };
  guesses?: { player_id: string; text: string; correct: boolean }[];
}

export type Hello = { role: "host"; token: string } | { role: "player"; name?: string; token?: string };

// The free-tier server sleeps when idle and can take about a minute to wake.
// Retry room creation through the cold start instead of failing on the first
// click, and tell the UI once it looks like a wake-up so it can say so.
export async function createRoom(
  onWaking: () => void = () => {},
): Promise<{ code: string; host_token: string; game_master: string }> {
  const deadline = Date.now() + 100_000;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return res.json();
      if (res.status < 500) throw new Error("Couldn't start a game right now. Try again in a minute.");
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Couldn't start")) throw e;
      // Network error / timeout / 5xx while the container wakes: keep trying.
    }
    if (Date.now() > deadline) {
      throw new Error("The server didn't wake up. Reload the page and try again.");
    }
    onWaking();
    await new Promise((r) => setTimeout(r, Math.min(1500 * attempt, 6000)));
  }
}

const playerKey = (code: string) => `gamenight.player.${code}`;

export function savedSeat(code: string): string | null {
  try {
    return localStorage.getItem(playerKey(code));
  } catch {
    return null;
  }
}

function saveSeat(code: string, token: string | null) {
  try {
    if (token) localStorage.setItem(playerKey(code), token);
    else localStorage.removeItem(playerKey(code));
  } catch {
    /* storage unavailable: rejoining after a refresh won't work */
  }
}

/** One live connection to a room, with automatic reconnects. */
export function useRoom(code: string, hello: Hello | null) {
  const [state, setState] = useState<RoomState | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const helloRef = useRef<Hello | null>(hello);
  helloRef.current = hello;

  useEffect(() => {
    if (!hello) return;
    let stopped = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/ws/${code}`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setOnline(true);
        const h = helloRef.current!;
        // After the first join, a phone reconnects with its seat token instead of its name.
        const seat = h.role === "player" ? savedSeat(code) : null;
        ws.send(JSON.stringify(seat ? { role: "player", token: seat } : h));
      };
      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "state") {
          setState(msg.state);
        } else if (msg.type === "welcome") {
          setError(null);
          if (msg.role === "player") {
            setMe(msg.player_id);
            saveSeat(code, msg.token);
          }
        } else if (msg.type === "error") {
          setError(msg.message);
          if (msg.fatal) {
            if (helloRef.current?.role === "player") saveSeat(code, null);
            stopped = true;
          }
        }
      };
      ws.onclose = () => {
        setOnline(false);
        if (stopped) return;
        retry = Math.min(retry + 1, 6);
        timer = setTimeout(connect, 400 * 2 ** retry);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [code, hello]);

  const send = (msg: object) => {
    setError(null);
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(msg));
    else setError("Reconnecting… try again in a second.");
  };

  return { state, me, error, online, send };
}
