export {
  findWriteRecovery,
  useWriteRecovery,
  writeRecovery,
  type RecoveryReceipt,
} from "../../api/write-recovery";

export const financeRecoveryKey = (employeeId: number, kind: string) =>
  `finance:${employeeId}:${kind}`;
