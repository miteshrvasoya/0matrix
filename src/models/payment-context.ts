export interface PaymentContext {
  amount: number;
  payment_method: string;
  payer_bank: string | null;
  region: string;
  timestamp: Date | string;
}
