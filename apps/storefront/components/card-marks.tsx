/**
 * Accepted-card marks (Visa, Mastercard, Whish cards), shown wherever card payment is
 * offered. White tiles in both themes, as the card schemes ask for their marks.
 */
export function CardMarks({ className = "" }: { className?: string }) {
  const box = "grid h-6 place-items-center border border-border bg-white";
  const tile = `${box} w-[38px]`;
  return (
    <span className={`inline-flex items-center gap-1.5 align-middle ${className}`}>
      <span className={tile} role="img" aria-label="Visa">
        <svg viewBox="0 0 24 24" className="h-[22px] w-[26px]" aria-hidden>
          <path
            fill="#1434CB"
            d="M9.112 8.262L5.97 15.758H3.92L2.374 9.775c-.094-.368-.175-.503-.461-.658C1.447 8.864.677 8.627 0 8.479l.046-.217h3.3a.904.904 0 01.894.764l.817 4.338 2.018-5.102zm8.033 5.049c.008-1.979-2.736-2.088-2.717-2.972.006-.269.262-.555.822-.628a3.66 3.66 0 011.913.336l.34-1.59a5.207 5.207 0 00-1.814-.333c-1.917 0-3.266 1.02-3.278 2.479-.012 1.079.963 1.68 1.698 2.04.756.367 1.01.603 1.006.931-.005.504-.602.725-1.16.734-.975.015-1.54-.263-1.992-.473l-.351 1.642c.453.208 1.289.39 2.156.398 2.037 0 3.37-1.006 3.377-2.564m5.061 2.447H24l-1.565-7.496h-1.656a.883.883 0 00-.826.55l-2.909 6.946h2.036l.405-1.12h2.488zm-2.163-2.656l1.02-2.815.588 2.815zm-8.16-4.84l-1.603 7.496H8.34l1.605-7.496z"
          />
        </svg>
      </span>
      <span className={tile} role="img" aria-label="Mastercard">
        <svg viewBox="0 0 32 20" className="h-[16px] w-[26px]" aria-hidden>
          <circle cx="11" cy="10" r="9" fill="#EB001B" />
          <circle cx="21" cy="10" r="9" fill="#F79E1B" />
          <path fill="#FF5F00" d="M16 2.52a9 9 0 000 14.96 9 9 0 000-14.96z" />
        </svg>
      </span>
      <span className={`${box} w-[60px] px-1.5`} role="img" aria-label="Whish">
        {/* Whish's own wordmark, as published on whish.money */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/payments/whish.svg" alt="" className="h-[14px] w-auto" />
      </span>
    </span>
  );
}
