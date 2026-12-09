import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function initials(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "AX";
  return trimmed.slice(0, 2).toUpperCase();
}
