/**
 * Built-in workflow template registry — index export.
 *
 * 顺序就是 gallery 默认顺序;难度从入门到进阶;每个模板覆盖不同的节点类型组合。
 */

import type { TemplateBlueprint } from '../template-types';
import { LISTING_APPROVAL_TEMPLATE } from './listing-approval.template';
import { REFUND_SAGA_TEMPLATE } from './refund-saga.template';
import { PPC_AUTOPILOT_TEMPLATE } from './ppc-autopilot.template';
import { REVIEW_DIGEST_TEMPLATE } from './review-digest.template';
import { INVENTORY_REORDER_TEMPLATE } from './inventory-reorder.template';
import { OPPORTUNITY_WEEKLY_TEMPLATE } from './opportunity-weekly.template';
import { PROFIT_ROLLUP_TEMPLATE } from './profit-rollup.template';
import { MAP_ENFORCEMENT_TEMPLATE } from './map-enforcement.template';
import { A_PLUS_GENERATOR_TEMPLATE } from './a-plus-generator.template';
import { SELLER_ONBOARDING_TEMPLATE } from './seller-onboarding.template';

export const BUILT_IN_TEMPLATES: TemplateBlueprint[] = [
  LISTING_APPROVAL_TEMPLATE,
  REFUND_SAGA_TEMPLATE,
  PPC_AUTOPILOT_TEMPLATE,
  REVIEW_DIGEST_TEMPLATE,
  INVENTORY_REORDER_TEMPLATE,
  OPPORTUNITY_WEEKLY_TEMPLATE,
  PROFIT_ROLLUP_TEMPLATE,
  MAP_ENFORCEMENT_TEMPLATE,
  A_PLUS_GENERATOR_TEMPLATE,
  SELLER_ONBOARDING_TEMPLATE,
];

export { LISTING_APPROVAL_TEMPLATE };
export { REFUND_SAGA_TEMPLATE };
export { PPC_AUTOPILOT_TEMPLATE };
export { REVIEW_DIGEST_TEMPLATE };
export { INVENTORY_REORDER_TEMPLATE };
export { OPPORTUNITY_WEEKLY_TEMPLATE };
export { PROFIT_ROLLUP_TEMPLATE };
export { MAP_ENFORCEMENT_TEMPLATE };
export { A_PLUS_GENERATOR_TEMPLATE };
export { SELLER_ONBOARDING_TEMPLATE };
