import { Field, ObjectType, Int, ID } from '@nestjs/graphql';
import { GraphQLISODateTime } from '@nestjs/graphql';

@ObjectType()
export class UserGql {
  @Field(() => ID) id!: string;
  @Field() email!: string;
  @Field({ nullable: true }) displayName?: string;
  @Field() tenantId!: string;
  @Field() locale!: string;
  @Field(() => GraphQLISODateTime) createdAt!: Date;
}

@ObjectType()
export class TenantGql {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() plan!: string;
  @Field(() => Int) seats!: number;
  @Field(() => GraphQLISODateTime) createdAt!: Date;
}

@ObjectType()
export class ConversationGql {
  @Field(() => ID) id!: string;
  @Field({ nullable: true }) title?: string;
  @Field() pinned!: boolean;
  @Field(() => GraphQLISODateTime, { nullable: true }) lastMessageAt?: Date;
  @Field(() => GraphQLISODateTime) createdAt!: Date;
}

@ObjectType()
export class BalanceGql {
  @Field(() => Int) credits!: number;
}

@ObjectType()
export class QuotaSliceGql {
  @Field(() => Int) spent!: number;
  @Field(() => Int) cap!: number;
  @Field(() => Int) remaining!: number;
}

@ObjectType()
export class QuotaStatusGql {
  @Field() plan!: string;
  @Field(() => QuotaSliceGql) daily!: QuotaSliceGql;
  @Field(() => QuotaSliceGql) monthly!: QuotaSliceGql;
}

@ObjectType()
export class KpiSummaryGql {
  @Field(() => Int) balance!: number;
  @Field(() => Int) jobs7d!: number;
  @Field(() => Int) jobs30d!: number;
  @Field() lifetimeRevenue!: number;
  @Field(() => Int) lifetimeOrders!: number;
}

@ObjectType()
export class FeatureCountGql {
  @Field() feature!: string;
  @Field(() => Int) count!: number;
}

@ObjectType()
export class MemoryItemGql {
  @Field(() => ID) id!: string;
  @Field() key!: string;
  @Field() value!: string;
  @Field() category!: string;
  @Field(() => GraphQLISODateTime) updatedAt!: Date;
}
