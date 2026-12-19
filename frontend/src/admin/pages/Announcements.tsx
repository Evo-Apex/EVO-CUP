/**
 * 公告管理：管理员写公告、发布 / 下架 / 删除；发布后用户打开网页弹窗一次。
 *
 * 弹窗的「已读」记在用户浏览器（localStorage 按公告 id），所以后台不需要
 * 已读列表：这张表只管内容本身——标题 / 正文 / 发布开关三件套。
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import {
  ErrorBlock,
  PageHeader,
  Panel,
  SkeletonRows,
  TableWrap,
  TD,
  TH,
  THead,
  TR,
} from "../components/AdminKit";

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  published: boolean;
  /** 人群：all 全站 / pending 资料待审核 / approved 资料已通过。 */
  audience: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

interface AnnouncementsResponse {
  items: AnnouncementRow[];
}

/** 人群徽章的中文名与色调：列表和编辑器共用。 */
const AUDIENCE_META: Record<string, { label: string; tone: "success" | "ember" | "muted" }> = {
  all: { label: "全站", tone: "success" },
  pending: { label: "待审核", tone: "ember" },
  approved: { label: "已通过", tone: "muted" },
};

/** 编辑弹窗的草稿态：row 为空 = 新建。 */
interface EditorState {
  row: AnnouncementRow | null;
  title: string;
  body: string;
  published: boolean;
  audience: string;
}

const EMPTY_EDITOR: EditorState = { row: null, title: "", body: "", published: true, audience: "all" };

export default function Announcements() {
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: qk.admin("announcements"),
    queryFn: () => api.get<AnnouncementsResponse>("/admin/announcements"),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "announcements"] });
  };

  const saveMutation = useMutation({
    mutationFn: async (draft: { row: AnnouncementRow | null; title: string; body: string; published: boolean; audience: string }) => {
      const payload = { title: draft.title, body: draft.body, published: draft.published, audience: draft.audience };
      if (draft.row) {
        return api.patch<AnnouncementRow>(`/admin/announcements/${draft.row.id}`, payload);
      }
      return api.post<AnnouncementRow>("/admin/announcements", payload);
    },
    onSuccess: (_result, draft) => {
      invalidate();
      setEditor(null);
      toast.success(draft.row ? "公告已保存" : "公告已创建");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "保存失败"),
  });

  const toggleMutation = useMutation({
    mutationFn: (row: AnnouncementRow) =>
      api.patch<AnnouncementRow>(`/admin/announcements/${row.id}`, {
        title: row.title,
        body: row.body,
        published: !row.published,
      }),
    onSuccess: (row) => {
      invalidate();
      toast.success(row.published ? "已发布" : "已下架");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "切换失败"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.del<{ deleted: string }>(`/admin/announcements/${id}`),
    onSuccess: () => {
      invalidate();
      setConfirmDeleteId(null);
      toast.success("公告已删除");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "删除失败"),
  });

  const rows = listQuery.data?.items ?? [];
  const target = confirmDeleteId ? rows.find((row) => row.id === confirmDeleteId) ?? null : null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="ops"
        title="公告管理"
        description="发布后全站用户打开网页弹窗一次；已读记在用户浏览器，按公告 id 去重。"
        actions={
          <Button onClick={() => setEditor({ ...EMPTY_EDITOR })}>
            <Plus className="mr-1.5 h-4 w-4" />
            新建公告
          </Button>
        }
      />

      <Panel>
        {listQuery.isError ? (
          <ErrorBlock
            title="公告加载失败"
            message={listQuery.error instanceof Error ? listQuery.error.message : "请求失败"}
            onRetry={() => void listQuery.refetch()}
          />
        ) : listQuery.isPending ? (
          <SkeletonRows rows={4} />
        ) : rows.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <Megaphone className="mx-auto mb-3 h-8 w-8 text-muted" />
            <p className="text-sm text-ink">还没有公告</p>
            <p className="mt-1 text-xs text-muted">写一条维护公告或赛事通知，发布后用户进站弹窗。</p>
          </div>
        ) : (
          <TableWrap minWidth="min-w-[720px]">
            <THead>
              <TH className="w-[34%]">标题</TH>
              <TH className="w-[10%]">状态</TH>
              <TH className="w-[16%]">创建人</TH>
              <TH className="w-[18%]">更新时间</TH>
              <TH className="w-[22%] text-right">操作</TH>
            </THead>
            <tbody>
              {rows.map((row) => (
                <TR key={row.id}>
                  <TD>
                    <button
                      type="button"
                      className="max-w-full truncate text-left font-medium text-ink hover:underline"
                      onClick={() =>
                        setEditor({ row, title: row.title, body: row.body, published: row.published, audience: row.audience })
                      }
                    >
                      {row.title}
                    </button>
                    {row.body ? (
                      <p className="mt-0.5 line-clamp-1 text-xs text-muted">{row.body}</p>
                    ) : null}
                  </TD>
                  <TD>
                    <Badge tone={row.published ? "success" : "muted"}>
                      {row.published ? "已发布" : "草稿"}
                    </Badge>
                    <Badge tone={AUDIENCE_META[row.audience]?.tone ?? "muted"}>
                      {AUDIENCE_META[row.audience]?.label ?? row.audience}
                    </Badge>
                  </TD>
                  <TD className="text-xs text-muted">{row.createdByName || "——"}</TD>
                  <TD className="text-xs tabular-nums text-muted">{formatDateTime(row.updatedAt)}</TD>
                  <TD>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => toggleMutation.mutate(row)}
                        disabled={toggleMutation.isPending}
                      >
                        {row.published ? "下架" : "发布"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setEditor({ row, title: row.title, body: row.body, published: row.published, audience: row.audience })
                        }
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDeleteId(row.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-danger" />
                      </Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        title={editor?.row ? "编辑公告" : "新建公告"}
        description="发布后用户打开网页弹窗一次；下架不删除，留着可再发布。"
        className="max-w-2xl"
      >
        {editor ? (
          <div className="space-y-4">
            <Field>
              <Label>标题</Label>
              <Input
                value={editor.title}
                maxLength={160}
                placeholder="例如：S7 赛季结算补偿公告"
                onChange={(event) => setEditor({ ...editor, title: event.target.value })}
              />
            </Field>
            <Field>
              <Label>正文</Label>
              <Textarea
                value={editor.body}
                rows={8}
                maxLength={4000}
                placeholder="公告正文，支持换行。"
                onChange={(event) => setEditor({ ...editor, body: event.target.value })}
              />
            </Field>
            <Field>
              <Label>人群</Label>
              <Select
                value={editor.audience}
                onChange={(event) => setEditor({ ...editor, audience: event.target.value })}
              >
                <option value="all">全站——所有登录用户</option>
                <option value="pending">待审核——资料还没通过审核的用户</option>
                <option value="approved">已通过——资料审核通过的用户</option>
              </Select>
            </Field>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={editor.published}
                onChange={(event) => setEditor({ ...editor, published: event.target.checked })}
              />
              立即发布
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setEditor(null)}>
                取消
              </Button>
              <Button
                disabled={!editor.title.trim() || saveMutation.isPending}
                onClick={() =>
                  saveMutation.mutate({
                    row: editor.row,
                    title: editor.title,
                    body: editor.body,
                    published: editor.published,
                    audience: editor.audience,
                  })
                }
              >
                {editor.row ? "保存" : "创建"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteId(null);
        }}
        title="删除公告"
        description="删除后弹窗候选随之消失，不可恢复。"
        className="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-ink">
            确认删除「<span className="font-medium">{target?.title ?? ""}</span>」？
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDeleteId(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={deleteMutation.isPending}
              onClick={() => target && deleteMutation.mutate(target.id)}
            >
              删除
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

export { Announcements };