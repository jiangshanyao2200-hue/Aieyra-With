export interface RedemptionBonusPolicy {
  base_quota: number;
  bonus_quota: number;
  total_quota: number;
  scope: "none";
}

export interface RedemptionReceipt {
  base_quota: number;
  bonus_quota: number;
  total_quota: number;
}
