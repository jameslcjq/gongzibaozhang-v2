export interface PaymentVoucher {
  id?: number;
  seq_no?: number;
  budget_unit?: string;
  voucher_no?: string;
  fund_source?: string;
  func_subject?: string;
  dept_eco_class?: string;
  gov_eco_class?: string;
  project_name?: string;
  pay_amount?: number;
  pay_date?: string;
  settle_date?: string;
  pay_method?: string;
  settle_method?: string;
  voucher_status?: string;
  payee_name?: string;
  payee_account?: string;
  payee_bank?: string;
  summary?: string;
  is_gov_procurement?: number;
  created_date?: string;
  operator?: string;
  indicator_no?: string;
  indicator_summary?: string;
  fund_nature?: string;
  year_month?: string;
  budget_unit_short?: string;
}

export interface VoucherDetail {
  id?: number;
  budget_unit?: string;
  voucher_type?: string;
  voucher_no?: string;
  subject_code?: string;
  subject_name?: string;
  debit?: number;
  credit?: number;
  summary?: string;
  attachment_count?: number;
  voucher_month?: string;
}
