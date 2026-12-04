// 接口契约的 TypeScript 表示（编码计划第 5 节为准，这里一一对应）。
import type { Failure } from './check/readSheet';
import type { Issue } from './check/rules';

export type Role = 'admin' | 'finance';

export interface Me { id: string; username: string; displayName: string; role: Role; mustChangePassword: boolean }

export interface AdminUser {
  id: string; username: string; displayName: string; role: string; status: 'active' | 'disabled' | string;
  createdAt: string | null; lastLoginAt: string | null;
}

export interface Limit { id: string; name: string; limit: string; updatedBy: { id: string; displayName: string }; updatedAt: string | null }

export type UploadStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface UploadSummary {
  id: string;
  fileName: string;
  uploader: { id: string; displayName: string };
  uploadedAt: string | null;
  checkMonth: string;
  status: UploadStatus | string;
  replaced: boolean;
  totalRows: number | null;
  processedRows: number;
  problemRows: number | null;
  failureSummary: string | null;
  replaces: { id: string; fileName: string | null; uploadedAt: string | null } | null;
  replacedBy: { id: string; fileName: string | null; uploadedAt: string | null; uploaderName: string | null } | null;
}

/** GET /api/uploads 的返回（迭代 2 编码计划 3.1）：allTotal 为不加任何筛选与搜索的全部上传记录条数 */
export interface UploadList {
  items: UploadSummary[];
  total: number;
  page: number;
  pageSize: number;
  allTotal: number;
}

export interface UploadDetail extends UploadSummary {
  queue: { ahead: number; current: { fileName: string; processedRows: number; totalRows: number | null } | null } | null;
  estimatedSecondsRemaining: number | null;
  issueCounts: Record<string, number> | null;
  limitsSnapshot: { name: string; limit: string }[] | null;
  failure: Failure | null;
}

export interface RowIssue {
  rowNumber: number;
  cells: Record<'部门' | '报销人' | '报销日期' | '类别' | '发票号码' | '金额', string>;
  issues: Issue[];
}

export interface ErrorBody { error: { code: string; message: string; details?: Record<string, unknown> } }
