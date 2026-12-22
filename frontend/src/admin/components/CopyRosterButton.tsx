import { useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/form";
import { copyText } from "@/features/tools/clipboard";
import type { TeamBrief } from "@/lib/types";

type RosterTeam = Pick<TeamBrief, "name" | "tag"> | null | undefined;

export function CopyRosterButton({ teams, disabled, draft = false }: {
  teams: RosterTeam[];
  disabled: boolean;
  draft?: boolean;
}) {
  const [manual, setManual] = useState("");
  const [copying, setCopying] = useState(false);

  async function copyRoster() {
    // Overstat 每行一队。保留重复简称及原有大小写，避免静默少队。
    const lines = teams.map((team) =>
      (team?.tag?.trim() || team?.name?.trim() || "").replace(/[\r\n\t\u2028\u2029]+/g, " "),
    );
    if (lines.some((line) => !line)) {
      toast.error("有正选战队缺少简称和队名，请刷新并核对名单");
      return;
    }
    const text = lines.join("\n");
    setCopying(true);
    try {
      const ok = await copyText(text, `已复制 ${lines.length} 支${draft ? "勾选的正选" : "正选"}战队，可粘贴到 Overstat`);
      if (!ok) setManual(text);
    } finally {
      setCopying(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled || copying || !teams.length}
        title={`复制${draft ? "当前勾选的" : "全部"}正选到 Overstat，每行一个简称，未填简称时使用队名`}
        onClick={copyRoster}>
        <Copy size={15} />复制正选名单（{teams.length}）
      </Button>
      {manual && (
        <Dialog open title="手动复制正选名单" onOpenChange={() => setManual("")}
          description="浏览器未能自动复制，请选中下方名单，复制后粘贴到 Overstat。">
          <Textarea autoFocus readOnly aria-label="正选名单" rows={12} value={manual}
            className="font-mono" onFocus={(event) => event.currentTarget.select()} />
        </Dialog>
      )}
    </>
  );
}
