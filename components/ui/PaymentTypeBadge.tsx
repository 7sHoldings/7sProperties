import { PAYMENT_TYPE_LABELS, paymentTypeOf, type PaymentType } from "@/lib/payments";

const TONES: Record<PaymentType, string> = {
  rent: "bg-stone-100 text-stone-700",
  prorated: "bg-sky-50 text-sky-800",
  deposit: "bg-indigo-50 text-indigo-800",
};

type Props = {
  /** A payment row, or a type directly. */
  payment?: any;
  type?: PaymentType;
  /** Hide the badge for ordinary rent, where it would just be noise. */
  hideRent?: boolean;
  className?: string;
};

export default function PaymentTypeBadge({ payment, type, hideRent, className = "" }: Props) {
  const resolved: PaymentType = type ?? paymentTypeOf(payment);
  if (hideRent && resolved === "rent") return null;
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded whitespace-nowrap ${TONES[resolved]} ${className}`}
    >
      {PAYMENT_TYPE_LABELS[resolved]}
    </span>
  );
}
