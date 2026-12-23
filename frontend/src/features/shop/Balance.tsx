import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion, animate, useMotionValue, useTransform } from "motion/react";
import { EPCoin } from "./coin";
import { ep, useBalance } from "./data";

export function EPNumber({ value }: { value: number }) {
  const n = useMotionValue(value);
  const display = useTransform(n, (n) => ep(Math.round(n)));
  const reduced = useReducedMotion();
  const last = useRef(value);
  useEffect(() => {
    if (last.current === value || reduced) {
      n.set(value);
      last.current = value;
      return;
    }
    last.current = value;
    const controls = animate(n, value, { duration: 0.68, ease: [0.2, 0.7, 0.15, 1] });
    return () => controls.stop();
  }, [value, n, reduced]);
  return <motion.span className="tabular-nums">{display}</motion.span>;
}

function BalanceReadout({ value }: { value: number }) {
  const previous = useRef(value);
  const [change, setChange] = useState<{ id: number; amount: number }>();
  const reduced = useReducedMotion();
  useEffect(() => {
    const amount = value - previous.current;
    previous.current = value;
    if (!amount || reduced) return;
    setChange({ id: Date.now(), amount });
    const timer = window.setTimeout(() => setChange(undefined), 1200);
    return () => window.clearTimeout(timer);
  }, [value, reduced]);
  return (
    <>
      <motion.span
        key={change?.id ?? 0}
        initial={change && !reduced ? { scale: 1.15, rotateY: -68 } : false}
        animate={{ scale: 1, rotateY: 0 }}
        transition={{ duration: 0.52, ease: "easeOut" }}
      >
        <EPCoin size={21} />
      </motion.span>
      <span>
        <EPNumber value={value} /> EP
      </span>
      {change && !reduced && (
        <motion.span
          key={"delta" + change.id}
          aria-hidden
          className="pointer-events-none absolute right-0 top-[95%] border border-line bg-panel px-2.5 py-1 font-bold tabular-nums text-ink"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: [0, 1, 1, 0], y: [-8, 0, 0, 6] }}
          transition={{ duration: 1.18, times: [0, 0.12, 0.72, 1] }}
        >
          {change.amount > 0 ? "+" : ""}
          {ep(change.amount)} EP
        </motion.span>
      )}
    </>
  );
}

export function StoreBalance() {
  const wallet = useBalance();
  if (!wallet.data) return null;
  return (
    <Link
      to="/store/ep"
      aria-label={`可用 ${ep(wallet.data.available)} EP，查看收支明细`}
      className="relative hidden min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap px-1 font-display text-sm font-bold text-ink hover:text-ember md:inline-flex"
    >
      <BalanceReadout key={wallet.data.userId} value={wallet.data.available} />
    </Link>
  );
}
