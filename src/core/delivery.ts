/**
 * Delivery colour pipelines, versioned (docs/COLOR_MANAGEMENT.md, finding 1). Every intermediate is RGB → YUV with
 * swscale's default BT.601 matrix (untagged) and the composition keeps that YUV; the delivery file is tagged BT.709.
 *
 *   legacy       no conversion: BT.601 YUV under a BT.709 tag. Players that honour the tag shift saturated colours
 *                (ΔE*ab ≈ 10 on a saturated green). Every film made before Part 3, ARCHIVE 001–003 included; the
 *                behaviour when a spec does not choose (`delivery.color` absent).
 *   bt709@1.0.0  the composed picture (shots, transitions, captions) is converted from the BT.601 to the BT.709
 *                matrix before the encode: the tag and the pixels agree. Opt-in per production.
 *
 * The filter itself is in src/lib/media/encoding.ts (deliveryColorFilter).
 */
export const DELIVERY_COLORS = ['legacy', 'bt709@1.0.0'] as const;
export type DeliveryColor = (typeof DELIVERY_COLORS)[number];

/** Productions whose delivery colour pipeline is a decision reserved for the owner (the validator refuses a change). */
export const PROTECTED_PRODUCTIONS = ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature'] as const;
