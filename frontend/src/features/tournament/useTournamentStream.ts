import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { qk } from "@/lib/api";
import type {
  StandingsView,
  TournamentDetailResponse,
  TournamentView,
} from "@/lib/types";

export interface TournamentStreamState {
  /** EventSource 是否处于 open 状态。 */
  connected: boolean;
  /** 最后一次收到命名事件的本地时间（ISO 字符串）。 */
  lastEventAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * 把 SSE 推来的 tournament 载荷合进缓存的详情响应。
 * 载荷可能是 TournamentView，也可能直接是 { tournament, registrations }。
 */
function mergeTournamentPayload(
  queryClient: QueryClient,
  id: string,
  payload: unknown,
): void {
  if (isRecord(payload) && "tournament" in payload && "registrations" in payload) {
    queryClient.setQueryData<TournamentDetailResponse>(
      qk.tournament(id),
      payload as unknown as TournamentDetailResponse,
    );
    return;
  }

  if (isRecord(payload)) {
    queryClient.setQueryData<TournamentDetailResponse>(qk.tournament(id), (prev) =>
      prev
        ? {
            ...prev,
            tournament: { ...prev.tournament, ...(payload as Partial<TournamentView>) },
          }
        : prev,
    );
  }

  void queryClient.invalidateQueries({ queryKey: qk.tournament(id) });
}

/**
 * 订阅赛事 SSE 通道：/api/tournaments/:id/stream
 * - standings：直接把 StandingsView 写进 qk.standings 缓存，并同步页头状态
 * - tournament：合并 tournament 字段（无法识别则 invalidate）
 * - registration / match：invalidate 对应查询
 */
export function useTournamentStream(id: string | undefined): TournamentStreamState {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;

    const streamId: string = id;
    let alive = true;
    const source = new EventSource(`/api/tournaments/${streamId}/stream`);

    const stamp = () => {
      if (alive) setLastEventAt(new Date().toISOString());
    };

    const handleOpen = () => {
      if (alive) setConnected(true);
    };

    // EventSource 会自行重连，这里只反映当前连接状态，不主动 close。
    const handleError = () => {
      if (alive) setConnected(false);
    };

    const handleStandings = (event: Event) => {
      const message = event as MessageEvent<string>;
      const data = parseJson<StandingsView>(message.data);
      stamp();
      if (!data || !Array.isArray(data.rows)) {
        void queryClient.invalidateQueries({ queryKey: qk.standings(streamId) });
        return;
      }
      queryClient.setQueryData(qk.standings(streamId), data);
      queryClient.setQueryData<TournamentDetailResponse>(qk.tournament(streamId), (prev) =>
        prev
          ? {
              ...prev,
              tournament: {
                ...prev.tournament,
                status: data.status,
                roundsPlayed: data.roundsPlayed,
                champion: data.champion ?? prev.tournament.champion,
              },
            }
          : prev,
      );
    };

    const handleTournament = (event: Event) => {
      const message = event as MessageEvent<string>;
      const data = parseJson<unknown>(message.data);
      stamp();
      mergeTournamentPayload(queryClient, streamId, data);
      void queryClient.invalidateQueries({ queryKey: ["tournaments", "captain-qq-groups"] });
    };

    const handleRegistration = (event: Event) => {
      stamp();
      void queryClient.invalidateQueries({ queryKey: ["tournaments", "captain-qq-groups"] });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(streamId) });
    };

    const handleMatch = (event: Event) => {
      stamp();
      void queryClient.invalidateQueries({ queryKey: qk.matches(streamId) });
    };

    const handleLanding = (event: Event) => {
      const message = event as MessageEvent<string>;
      const data = parseJson<unknown>(message.data);
      stamp();
      // 波 P16：选点 / 回来 / 重抽的广播——落点板立刻换新轮次，
      // 不再等 2 秒轮询；旧板子上连点会撞「还没轮到你们队」。
      if (data) queryClient.setQueryData(["landing", streamId], data);
    };

    source.addEventListener("open", handleOpen);
    source.addEventListener("error", handleError);
    source.addEventListener("standings", handleStandings);
    source.addEventListener("tournament", handleTournament);
    source.addEventListener("registration", handleRegistration);
    source.addEventListener("match", handleMatch);
    source.addEventListener("landing", handleLanding);

    return () => {
      alive = false;
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleError);
      source.removeEventListener("standings", handleStandings);
      source.removeEventListener("tournament", handleTournament);
      source.removeEventListener("registration", handleRegistration);
      source.removeEventListener("match", handleMatch);
      source.removeEventListener("landing", handleLanding);
      source.close();
    };
  }, [id, queryClient]);

  return { connected, lastEventAt };
}

/** 每秒触发一次重渲染，供倒计时使用。返回值是当前时间戳。 */
export function useSecondTick(): number {
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return tick;
}
