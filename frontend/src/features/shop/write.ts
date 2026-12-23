import { useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

// 禁止把一次确认变成网络恢复后、甚至切换账号后才执行的操作。
export function useShopMutation<T, V = void>(
  options: Pick<UseMutationOptions<T, Error, V>, "onError" | "onSuccess" | "onSettled"> & {
    mutationFn: (variables: V) => Promise<T>;
  },
) {
  const userID = useAuthStore((state) => state.user?.id);
  return useMutation<T, Error, V>({
    ...options,
    networkMode: "always",
    retry: false,
    gcTime: 0,
    mutationFn: (input: V) => {
      const current = useAuthStore.getState();
      if (!current.token || !userID || current.user?.id !== userID) {
        throw new ApiError("账号已切换，请重新确认", 0, "not_sent");
      }
      if (navigator.onLine === false) {
        throw new ApiError("当前离线，操作未发送。联网后请重新确认。", 0, "not_sent");
      }
      return options.mutationFn(input);
    },
  });
}

export function uncertain(error: Error | null) {
  if (!error) return false;
  if (!(error instanceof ApiError)) return true;
  return (
    error.code !== "not_sent" &&
    (!error.status || error.status >= 500 || error.status === 408 || error.code === "invalid_response")
  );
}

// 只保存待核对的请求号，不保存理由、收件信息或兑换码。刷新页面后仍沿用原编号。
const identifiers = new Map<string, string>();
export function pendingID(scope: string) {
  try {
    return sessionStorage.getItem("evo:pending:" + scope) || identifiers.get(scope);
  } catch {
    return identifiers.get(scope);
  }
}
export function trackID(scope: string, id: string) {
  identifiers.set(scope, id);
  try {
    sessionStorage.setItem("evo:pending:" + scope, id);
  } catch {
    /* 隐私模式回退到当前页面内存 */
  }
}
export function forgetID(scope: string, id: string) {
  if (pendingID(scope) !== id) return;
  identifiers.delete(scope);
  try {
    sessionStorage.removeItem("evo:pending:" + scope);
  } catch {
    /* 同上 */
  }
}
