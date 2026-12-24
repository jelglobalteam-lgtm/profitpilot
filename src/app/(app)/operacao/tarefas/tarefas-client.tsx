"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  ChevronsUp,
  Equal,
  Pencil,
  Plus,
  Search,
  Store,
  Trash2,
  UserPlus,
  UserRound,
  X,
} from "lucide-react";
import {
  OPERATION_TASK_PRIORITIES,
  OPERATION_TASK_PRIORITY_LABEL,
  OPERATION_TASK_STATUS_LABEL,
  type OperationTaskBoard,
  type OperationTaskPriority,
  type OperationTaskStatus,
  type OperationTaskView,
} from "@/lib/operation-tasks-types";
import {
  addTaskPersonAction,
  removeTaskPersonAction,
  createOperationTaskAction,
  deleteOperationTaskAction,
  moveOperationTaskAction,
  updateOperationTaskAction,
} from "@/app/(app)/operacao/actions";
import { cn } from "@/lib/utils";

const COLUMNS: OperationTaskStatus[] = ["todo", "doing", "done"];

const COLUMN_DOT: Record<OperationTaskStatus, string> = {
  todo: "bg-muted-foreground",
  doing: "bg-accent",
  done: "bg-positive",
};

function PriorityIcon({ priority, className }: { priority: OperationTaskPriority; className?: string }) {
  const common = cn("h-4 w-4 shrink-0", className);
  const label = `Prioridade ${OPERATION_TASK_PRIORITY_LABEL[priority].toLowerCase()}`;
  if (priority === "urgent") return <ChevronsUp aria-label={label} className={cn(common, "text-negative")} />;
  if (priority === "high") return <ChevronUp aria-label={label} className={cn(common, "text-orange-500")} />;
  if (priority === "low") return <ChevronDown aria-label={label} className={cn(common, "text-sky-500")} />;
  return <Equal aria-label={label} className={cn(common, "text-warning")} />;
}

const AVATAR_COLORS = [
  "bg-sky-600",
  "bg-violet-600",
  "bg-emerald-600",
  "bg-amber-600",
  "bg-rose-600",
  "bg-teal-600",
  "bg-indigo-600",
];

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function Avatar({
  name,
  id,
  size = "sm",
  className,
}: {
  name: string | null;
  id: string | null;
  size?: "sm" | "md";
  className?: string;
}) {
  const dim = size === "sm" ? "h-6 w-6 text-[10px]" : "h-8 w-8 text-xs";
  if (!name || !id) {
    return (
      <span
        title="Sem responsável"
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/60 bg-background text-muted-foreground",
          dim,
          className,
        )}
      >
        <UserRound aria-hidden className="h-3.5 w-3.5" />
      </span>
    );
  }
  const color = AVATAR_COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length];
  return (
    <span
      title={name}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white", color, dim, className)}
    >
      {initials(name)}
    </span>
  );
}

type Draft = {
  title: string;
  description: string;
  status: OperationTaskStatus;
  priority: OperationTaskPriority;
  assigneeId: string;
  storeId: string;
  dueDate: string;
};

const EMPTY_DRAFT: Draft = {
  title: "",
  description: "",
  status: "todo",
  priority: "medium",
  assigneeId: "",
  storeId: "",
  dueDate: "",
};

type DialogState =
  | { mode: "create"; status: OperationTaskStatus; seq: number }
  | { mode: "edit"; task: OperationTaskView };

export function TarefasClient({
  board,
  canEdit,
  initialStore = "",
  initialMine = false,
  initialUnassigned = false,
  initialTaskId = "",
}: {
  board: OperationTaskBoard;
  canEdit: boolean;
  /** "" = todas, "workspace" = só gerais, ou ID da loja. */
  initialStore?: string;
  initialMine?: boolean;
  initialUnassigned?: boolean;
  /** ID da tarefa a abrir logo (?tarefa=). */
  initialTaskId?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Cópia local para mover cartões sem esperar pelo servidor.
  const [columns, setColumns] = useState(board.columns);
  const [seen, setSeen] = useState(board.columns);
  if (seen !== board.columns) {
    setSeen(board.columns);
    setColumns(board.columns);
  }

  const [q, setQ] = useState("");
  const [storeFilter, setStoreFilter] = useState(initialStore);
  const [people, setPeople] = useState<string[]>(
    initialMine ? [board.currentUserId] : initialUnassigned ? ["none"] : [],
  );
  const [priorityFilter, setPriorityFilter] = useState<OperationTaskPriority | "">("");
  const [dialog, setDialog] = useState<DialogState | null>(() => {
    if (!initialTaskId) return null;
    const task = Object.values(board.columns)
      .flat()
      .find((t) => t.id === initialTaskId);
    return task ? { mode: "edit", task } : null;
  });
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ col: OperationTaskStatus; index: number } | null>(null);

  // Atalho do Jira: C cria uma tarefa.
  useEffect(() => {
    if (!canEdit) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
        return;
      }
      if (e.key.toLowerCase() === "c" && !e.metaKey && !e.ctrlKey && !e.altKey && !dialog) {
        e.preventDefault();
        setDialog({ mode: "create", status: "todo", seq: Date.now() });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, dialog]);

  const filtersOn = !!q.trim() || !!storeFilter || people.length > 0 || !!priorityFilter;
  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    const matches = (t: OperationTaskView) => {
      if (term && !`${t.key ?? ""} ${t.title} ${t.description}`.toLowerCase().includes(term)) return false;
      if (storeFilter === "workspace" && t.storeId) return false;
      if (storeFilter && storeFilter !== "workspace" && t.storeId !== storeFilter) return false;
      if (people.length && !people.includes(t.assigneeId ?? "none")) return false;
      if (priorityFilter && t.priority !== priorityFilter) return false;
      return true;
    };
    return {
      todo: columns.todo.filter(matches),
      doing: columns.doing.filter(matches),
      done: columns.done.filter(matches),
    };
  }, [columns, q, storeFilter, people, priorityFilter]);
  const total = columns.todo.length + columns.doing.length + columns.done.length;

  function refreshAfter(action: () => Promise<{ error?: string }>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const r = await action();
      if (r.error) setError(r.error);
      else after?.();
      router.refresh();
    });
  }

  function move(id: string, to: OperationTaskStatus, rawIndex: number) {
    if (!canEdit) return;
    let index = rawIndex;
    let moved: OperationTaskView | undefined;
    const next = { todo: [...columns.todo], doing: [...columns.doing], done: [...columns.done] };
    for (const c of COLUMNS) {
      const i = next[c].findIndex((t) => t.id === id);
      if (i >= 0) {
        moved = next[c].splice(i, 1)[0];
        if (c === to && i < index) index -= 1;
        break;
      }
    }
    if (!moved) return;
    next[to].splice(index, 0, { ...moved, status: to });
    setColumns(next);
    refreshAfter(() => moveOperationTaskAction({ id, status: to, position: index }));
  }

  const togglePerson = (id: string) =>
    setPeople((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const onlyMine = people.length === 1 && people[0] === board.currentUserId;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Operação</p>
          <h1 className="text-2xl font-semibold tracking-tight">Tarefas</h1>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setDialog({ mode: "create", status: "todo", seq: Date.now() })}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-medium text-accent-foreground shadow-sm hover:opacity-90"
            title="Criar tarefa (tecla C)"
          >
            <Plus className="h-4 w-4" /> Criar tarefa
          </button>
        )}
      </div>

      {/* Barra de filtros, como no Jira */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Pesquisar tarefas"
            className="h-9 w-56 rounded-lg border border-border bg-surface pl-8 pr-3 text-sm"
          />
        </label>

        <div className="flex items-center -space-x-1.5 pl-1">
          {board.members.map((m) => (
            <button
              key={m.userId}
              type="button"
              onClick={() => togglePerson(m.userId)}
              title={m.isSelf ? `${m.name} (eu)` : m.external ? `${m.name} (sem conta)` : m.name}
              className={cn(
                "relative rounded-full ring-2 transition-transform hover:z-10 hover:-translate-y-0.5",
                people.includes(m.userId) ? "z-10 ring-accent" : "ring-background",
              )}
            >
              <Avatar name={m.name} id={m.userId} size="md" />
            </button>
          ))}
          <button
            type="button"
            onClick={() => togglePerson("none")}
            title="Sem responsável"
            className={cn(
              "relative rounded-full ring-2 transition-transform hover:z-10 hover:-translate-y-0.5",
              people.includes("none") ? "z-10 ring-accent" : "ring-background",
            )}
            aria-label="Sem responsável"
          >
            <Avatar name={null} id={null} size="md" />
          </button>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setPeopleOpen(true)}
            title="Gerir pessoas (responsáveis sem conta)"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Gerir pessoas (responsáveis sem conta)"
          >
            <UserPlus className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setPeople(onlyMine ? [] : [board.currentUserId])}
          className={cn(
            "h-9 rounded-lg border px-3 text-sm font-medium",
            onlyMine ? "border-accent bg-accent/10 text-accent" : "border-border bg-surface hover:bg-muted",
          )}
        >
          Só as minhas
        </button>

        <select
          value={storeFilter}
          onChange={(e) => setStoreFilter(e.target.value)}
          aria-label="Filtrar por loja"
          className={cn("h-9 rounded-lg border bg-surface px-2.5 text-sm", storeFilter ? "border-accent text-accent" : "border-border")}
        >
          <option value="">Todas as lojas</option>
          <option value="workspace">Workspace (geral)</option>
          {board.stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as OperationTaskPriority | "")}
          aria-label="Filtrar por prioridade"
          className={cn(
            "h-9 rounded-lg border bg-surface px-2.5 text-sm",
            priorityFilter ? "border-accent text-accent" : "border-border",
          )}
        >
          <option value="">Prioridade</option>
          {OPERATION_TASK_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {OPERATION_TASK_PRIORITY_LABEL[p]}
            </option>
          ))}
        </select>

        {filtersOn && (
          <button
            type="button"
            onClick={() => {
              setQ("");
              setStoreFilter("");
              setPeople([]);
              setPriorityFilter("");
            }}
            className="h-9 rounded-lg px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Limpar filtros
          </button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {total} {total === 1 ? "tarefa" : "tarefas"}
          {canEdit && <span className="hidden lg:inline"> · tecla C para criar</span>}
        </span>
      </div>

      {error && (
        <p className="flex items-start gap-2 rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
          <span className="flex-1">{error}</span>
          <button type="button" aria-label="Fechar" onClick={() => setError(null)}>
            <X className="h-4 w-4" />
          </button>
        </p>
      )}

      {/* Quadro */}
      <div className="grid gap-4 md:grid-cols-3">
        {COLUMNS.map((col) => (
          <section
            key={col}
            className={cn(
              "flex min-h-[60vh] flex-col rounded-xl bg-muted/30 p-2 transition-colors",
              dragId && dropAt?.col === col && "bg-accent/10",
            )}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              if (dropAt?.col !== col) setDropAt({ col, index: visible[col].length });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragId && dropAt) {
                // Com filtros, a posição é a do cartão visível na coluna completa.
                const target = visible[col][dropAt.index];
                const index = target ? columns[col].findIndex((t) => t.id === target.id) : columns[col].length;
                move(dragId, col, index);
              }
              setDragId(null);
              setDropAt(null);
            }}
          >
            <header className="flex items-center gap-2 px-2 pb-2 pt-1">
              <span className={cn("h-2 w-2 rounded-full", COLUMN_DOT[col])} />
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {OPERATION_TASK_STATUS_LABEL[col]}
              </h2>
              <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                {visible[col].length}
              </span>
            </header>

            <ul className="flex flex-1 flex-col gap-2">
              {visible[col].map((t, i) => (
                <li
                  key={t.id}
                  draggable={canEdit}
                  onDragStart={(e) => {
                    setDragId(t.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropAt(null);
                  }}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    const index = e.clientY < r.top + r.height / 2 ? i : i + 1;
                    if (dropAt?.col !== col || dropAt.index !== index) setDropAt({ col, index });
                  }}
                  className="relative"
                >
                  {dragId && dropAt?.col === col && dropAt.index === i && (
                    <span className="absolute -top-1.5 left-1 right-1 h-0.5 rounded-full bg-accent" />
                  )}
                  <TaskCard task={t} dragging={dragId === t.id} onOpen={() => setDialog({ mode: "edit", task: t })} />
                  {dragId && dropAt?.col === col && dropAt.index === i + 1 && i === visible[col].length - 1 && (
                    <span className="absolute -bottom-1.5 left-1 right-1 h-0.5 rounded-full bg-accent" />
                  )}
                </li>
              ))}
              {visible[col].length === 0 && (
                <li className="rounded-lg border border-dashed border-border px-3 py-8 text-center text-xs text-muted-foreground">
                  {filtersOn ? "Nenhuma tarefa com estes filtros." : "Sem tarefas."}
                </li>
              )}
            </ul>

            {canEdit && (
              <button
                type="button"
                onClick={() => setDialog({ mode: "create", status: col, seq: Date.now() })}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Plus className="h-4 w-4" /> Criar
              </button>
            )}
          </section>
        ))}
      </div>

      {peopleOpen && (
        <PeopleDialog
          people={board.members.filter((m) => m.external)}
          pending={pending}
          onClose={() => setPeopleOpen(false)}
          onAdd={(name, done) => refreshAfter(() => addTaskPersonAction(name), done)}
          onRemove={(id) => refreshAfter(() => removeTaskPersonAction(id.replace(/^p:/, "")))}
        />
      )}

      {dialog && (
        <TaskDialog
          key={dialog.mode === "edit" ? dialog.task.id : `new-${dialog.seq}`}
          board={board}
          canEdit={canEdit}
          pending={pending}
          initial={
            dialog.mode === "edit"
              ? {
                  title: dialog.task.title,
                  description: dialog.task.description,
                  status: dialog.task.status,
                  priority: dialog.task.priority,
                  assigneeId: dialog.task.assigneeId ?? "",
                  storeId: dialog.task.storeId ?? "",
                  dueDate: dialog.task.dueDate ? dialog.task.dueDate.slice(0, 10) : "",
                }
              : {
                  ...EMPTY_DRAFT,
                  status: dialog.status,
                  storeId: storeFilter && storeFilter !== "workspace" ? storeFilter : "",
                }
          }
          task={dialog.mode === "edit" ? dialog.task : null}
          onClose={() => setDialog(null)}
          onCreate={(d, again) =>
            refreshAfter(
              () =>
                createOperationTaskAction({
                  title: d.title,
                  description: d.description,
                  status: d.status,
                  priority: d.priority,
                  storeId: d.storeId || undefined,
                  assigneeId: d.assigneeId || undefined,
                  dueDate: d.dueDate || undefined,
                }),
              () => setDialog(again ? { mode: "create", status: d.status, seq: Date.now() } : null),
            )
          }
          onSave={(id, d) =>
            refreshAfter(
              () =>
                updateOperationTaskAction({
                  id,
                  title: d.title,
                  description: d.description,
                  status: d.status,
                  priority: d.priority,
                  storeId: d.storeId || null,
                  assigneeId: d.assigneeId || null,
                  dueDate: d.dueDate || null,
                }),
              () => setDialog(null),
            )
          }
          onDelete={(id) => refreshAfter(() => deleteOperationTaskAction(id), () => setDialog(null))}
        />
      )}
    </div>
  );
}

/** Pessoas sem conta no ProfitPilot que podem ser responsáveis de tarefas. */
function PeopleDialog({
  people,
  pending,
  onClose,
  onAdd,
  onRemove,
}: {
  people: Array<{ userId: string; name: string }>;
  pending: boolean;
  onClose: () => void;
  onAdd: (name: string, done: () => void) => void;
  onRemove: (id: string) => void;
}) {
  const [name, setName] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-[12vh]" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl">
        <div className="flex items-start gap-2">
          <div className="flex-1">
            <h2 className="text-lg font-semibold">Pessoas da equipa</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Responsáveis sem conta no ProfitPilot: pode atribuir-lhes tarefas, mas não entram na app.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Fechar">
            <X className="h-4 w-4" />
          </button>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim().length < 2) return;
            onAdd(name, () => setName(""));
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="Nome, ex.: Laura Alves"
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={pending || name.trim().length < 2}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            Adicionar
          </button>
        </form>
        {people.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ainda não há pessoas sem conta.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {people.map((p) => (
              <li key={p.userId} className="flex items-center gap-3 px-3 py-2">
                <Avatar name={p.name} id={p.userId} />
                <span className="min-w-0 flex-1 break-words text-sm">{p.name}</span>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (window.confirm(`Tirar ${p.name} da lista? As tarefas dela ficam sem responsável.`)) onRemove(p.userId);
                  }}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-negative"
                  title="Tirar da lista"
                  aria-label="Tirar da lista"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TaskCard({ task, dragging, onOpen }: { task: OperationTaskView; dragging: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "block w-full rounded-lg border border-border bg-surface p-3 text-left shadow-sm transition-all hover:border-foreground/30 hover:shadow-md",
        dragging && "opacity-40",
      )}
    >
      <p className={cn("line-clamp-3 break-words text-sm leading-snug", task.status === "done" && "text-muted-foreground line-through")}>
        {task.title}
      </p>
      {(task.storeName || task.dueDateLabel) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {task.storeName && (
            <span className="inline-flex max-w-[10rem] items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              <Store className="h-3 w-3 shrink-0" />
              <span className="truncate">{task.storeName}</span>
            </span>
          )}
          {task.dueDateLabel && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]",
                task.isOverdue ? "bg-negative/15 font-medium text-negative" : "bg-muted text-muted-foreground",
              )}
              title={task.isOverdue ? "Lembrete em atraso" : "Lembrete"}
            >
              <Calendar className="h-3 w-3" />
              {task.dueDateLabel}
            </span>
          )}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <PriorityIcon priority={task.priority} />
                <span className="flex-1" />
        <Avatar name={task.assigneeName} id={task.assigneeId} />
      </div>
    </button>
  );
}

/** Texto com os links (http/https) clicáveis, abertos noutro separador. */
function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"')\]]+)/g);
  return (
    <>
      {parts.map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noreferrer" className="break-all text-accent underline underline-offset-2 hover:opacity-80">
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function TaskDialog({
  board,
  canEdit,
  pending,
  initial,
  task,
  onClose,
  onCreate,
  onSave,
  onDelete,
}: {
  board: OperationTaskBoard;
  canEdit: boolean;
  pending: boolean;
  initial: Draft;
  task: OperationTaskView | null;
  onClose: () => void;
  onCreate: (d: Draft, again: boolean) => void;
  onSave: (id: string, d: Draft) => void;
  onDelete: (id: string) => void;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [again, setAgain] = useState(false);
  // Tarefa nova: edição ativa. Tarefa guardada: só leitura até carregar em Editar.
  const [editing, setEditing] = useState(!task);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((cur) => ({ ...cur, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const ro = !canEdit;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function submit() {
    if (!d.title.trim() || pending) return;
    if (!task) onCreate(d, again);
    else if (dirty) onSave(task.id, d);
    else onClose();
  }

  const field = "w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm disabled:opacity-70";
  const assignee = board.members.find((m) => m.userId === d.assigneeId);

  return (
    <div
      role="dialog"
      aria-modal
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-[8vh]"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="w-full max-w-3xl overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
      >
        <header className="flex items-center gap-2 border-b border-border px-5 py-3">
          {task ? (
            <span className="text-xs font-medium tabular-nums text-muted-foreground">{task.key ?? "Tarefa"}</span>
          ) : (
            <span className="text-sm font-semibold">Criar tarefa</span>
          )}
          <span className="flex-1" />
          {task && canEdit && (
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                if (window.confirm("Apagar esta tarefa?")) onDelete(task.id);
              }}
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-negative"
              title="Apagar tarefa"
              aria-label="Apagar tarefa"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Fechar">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="grid md:grid-cols-[1fr_15rem]">
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            {editing && !ro ? (
              <>
                <textarea
                  autoFocus
                  value={d.title}
                  onChange={(e) => set("title", e.target.value.replace(/\n/g, " "))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  maxLength={200}
                  rows={2}
                  placeholder="O que é preciso fazer?"
                  aria-label="Título"
                  className="w-full resize-none rounded-lg border border-border bg-background px-2 py-1.5 text-lg font-semibold leading-snug focus:outline-none"
                />
                <div>
                  <p className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">Descrição</p>
                  <textarea
                    value={d.description}
                    onChange={(e) => set("description", e.target.value)}
                    rows={12}
                    maxLength={2000}
                    placeholder="Adicione detalhes, links ou passos…"
                    className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-relaxed"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start gap-2">
                  <h2 className="min-w-0 flex-1 break-words text-xl font-semibold leading-snug">{d.title}</h2>
                  {!ro && (
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
                    >
                      <Pencil className="h-3.5 w-3.5" /> Editar
                    </button>
                  )}
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">Descrição</p>
                  {d.description.trim() ? (
                    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                      <Linkified text={d.description} />
                    </div>
                  ) : (
                    <p className="text-sm italic text-muted-foreground">Sem descrição.</p>
                  )}
                </div>
              </>
            )}
          </div>

          <aside className="space-y-3 border-t border-border bg-muted/20 p-5 md:border-l md:border-t-0">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Estado</span>
              <select
                value={d.status}
                onChange={(e) => set("status", e.target.value as OperationTaskStatus)}
                disabled={ro}
                className={field}
              >
                {COLUMNS.map((c) => (
                  <option key={c} value={c}>
                    {OPERATION_TASK_STATUS_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Responsável</span>
              <div className="flex items-center gap-2">
                <Avatar name={assignee?.name ?? null} id={assignee?.userId ?? null} />
                <select
                  value={d.assigneeId}
                  onChange={(e) => set("assigneeId", e.target.value)}
                  disabled={ro}
                  aria-label="Responsável"
                  className={field}
                >
                  <option value="">Sem responsável</option>
                  {board.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                      {m.isSelf ? " (eu)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              {!ro && d.assigneeId !== board.currentUserId && (
                <button type="button" onClick={() => set("assigneeId", board.currentUserId)} className="text-xs text-accent hover:underline">
                  Atribuir a mim
                </button>
              )}
            </div>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Prioridade</span>
              <div className="flex items-center gap-2">
                <PriorityIcon priority={d.priority} />
                <select
                  value={d.priority}
                  onChange={(e) => set("priority", e.target.value as OperationTaskPriority)}
                  disabled={ro}
                  aria-label="Prioridade"
                  className={field}
                >
                  {OPERATION_TASK_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {OPERATION_TASK_PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Loja</span>
              <select value={d.storeId} onChange={(e) => set("storeId", e.target.value)} disabled={ro} className={field}>
                <option value="">Workspace (geral)</option>
                {board.stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Lembrete</span>
              <div className="flex items-center gap-1">
                <input
                  type="date"
                  value={d.dueDate}
                  onChange={(e) => set("dueDate", e.target.value)}
                  disabled={ro}
                  aria-label="Lembrete"
                  className={field}
                />
                {d.dueDate && !ro && (
                  <button
                    type="button"
                    onClick={() => set("dueDate", "")}
                    className="rounded-md p-1 text-muted-foreground hover:bg-muted"
                    aria-label="Tirar lembrete"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            {task && (
              <p className="pt-1 text-[11px] text-muted-foreground">
                Atualizada {new Date(task.updatedAt).toLocaleString("pt-PT", { dateStyle: "medium", timeStyle: "short" })}
              </p>
            )}
          </aside>
        </div>

        {canEdit && (
          <footer className="flex items-center gap-3 border-t border-border px-5 py-3">
            {!task && (
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />
                Criar outra
              </label>
            )}
            <span className="flex-1" />
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm hover:bg-muted">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={pending || !d.title.trim() || (!!task && !dirty)}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              {pending ? "A guardar…" : task ? "Guardar" : "Criar"}
            </button>
          </footer>
        )}
      </form>
    </div>
  );
}
