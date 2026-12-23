/** Public metadata for the owner. A raw credential is returned only at creation. */
export type AgentRole = 'viewer' | 'suggest' | 'editor';
export interface AgentTask {
  id: string;
  text: string;
  status: 'assigned' | 'working' | 'blocked' | 'done';
  note?: string;
  updated: number;
}
export interface AgentKey {
  id: string;
  name: string;
  role: AgentRole;
  /** OAuth connections have rotating credentials. Only the grant's lifetime is public. */
  oauth?: true;
  created: number;
  expires: number;
  lastUsed?: number;
  task?: AgentTask;
}
export interface AgentChange {
  id: string;
  keyId: string;
  name: string;
  status: 'pending' | 'applied';
  at: number;
  expires: number;
  details: AgentItemChange[];
}
export interface AgentItemChange {
  id: string;
  action: 'Add' | 'Edit' | 'Remove';
  kind: string;
  before?: string;
  after?: string;
  properties: string[];
}
export interface AgentAccess {
  endpoint: string | null;
  keys: AgentKey[];
  changes: AgentChange[];
}
