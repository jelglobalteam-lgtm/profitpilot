export type OperationTaskStatus = "todo" | "doing" | "done";

export const OPERATION_TASK_STATUSES: OperationTaskStatus[] = [
  "todo",
  "doing",
  "done",
];

export const OPERATION_TASK_STATUS_LABEL: Record<OperationTaskStatus, string> = {
  todo: "Por fazer",
  doing: "Em progresso",
  done: "Concluído",
};

export type OperationTaskPriority = "low" | "medium" | "high" | "urgent";

export const OPERATION_TASK_PRIORITIES: OperationTaskPriority[] = ["urgent", "high", "medium", "low"];

export const OPERATION_TASK_PRIORITY_LABEL: Record<OperationTaskPriority, string> = {
  urgent: "Urgente",
  high: "Alta",
  medium: "Média",
  low: "Baixa",
};

export function normalizeOperationTaskPriority(raw: string | null | undefined): OperationTaskPriority {
  return raw === "low" || raw === "high" || raw === "urgent" ? raw : "medium";
}

export type WorkspaceMemberOption = {
  userId: string;
  name: string;
  isSelf: boolean;
  /** Pessoa sem conta no ProfitPilot (ID "p:<id>"). */
  external?: boolean;
};

export type OperationTaskView = {
  id: string;
  title: string;
  description: string;
  status: OperationTaskStatus;
  priority: OperationTaskPriority;
  /** Chave curta (ex.: TAR-12); null em tarefas antigas ainda sem número. */
  key: string | null;
  position: number;
  storeId: string | null;
  storeName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  isAssignedToMe: boolean;
  dueDate: string | null;
  dueDateLabel: string | null;
  isOverdue: boolean;
  updatedAt: string;
};

export type OperationTaskBoard = {
  columns: Record<OperationTaskStatus, OperationTaskView[]>;
  stores: { id: string; name: string }[];
  members: WorkspaceMemberOption[];
  currentUserId: string;
};

export function normalizeOperationTaskStatus(
  raw: string | null | undefined,
): OperationTaskStatus {
  if (raw === "doing" || raw === "done") return raw;
  return "todo";
}
