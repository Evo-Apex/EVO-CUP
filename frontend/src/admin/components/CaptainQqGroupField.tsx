import type { UseFormRegisterReturn } from "react-hook-form";
import { z } from "zod";
import { Field, FieldError, Input, Label } from "@/components/ui/form";

export const captainQqGroupField = z
  .string()
  .trim()
  .regex(/^(?:[1-9][0-9]{4,11})?$/, "请输入 5 至 12 位数字，首位不能为 0");

export function CaptainQqGroupField({
  id,
  registration,
  error,
}: {
  id: string;
  registration: UseFormRegisterReturn<"captainQqGroup">;
  error?: string;
}) {
  return (
    <Field>
      <Label htmlFor={id}>队长 QQ 群号（选填）</Label>
      <div className="grid items-center gap-1.5 sm:grid-cols-2 sm:gap-4">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          className="font-mono tabular-nums"
          placeholder="5 至 12 位数字，留空不显示"
          aria-invalid={!!error}
          aria-describedby={`${id}-hint`}
          {...registration}
        />
        <p id={`${id}-hint`} className="text-[12px] leading-relaxed text-muted">
          公布参赛名单后，仅正选战队的队长可见。
        </p>
      </div>
      <FieldError>{error}</FieldError>
    </Field>
  );
}
