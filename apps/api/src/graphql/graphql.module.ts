import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { MeResolver } from './resolvers/me.resolver';
import { AnalyticsModule } from '../modules/analytics/analytics.module';
import { BillingModule } from '../modules/billing/billing.module';
import { AuthModule } from '../modules/auth/auth.module';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    AnalyticsModule,
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      path: '/api/v1/graphql',
      context: ({ req }) => ({ req }),
      playground: false,
      plugins: [ApolloServerPluginLandingPageLocalDefault({ embed: true })],
      introspection: process.env.NODE_ENV !== 'production',
    }),
  ],
  providers: [MeResolver],
})
export class AppGraphQLModule {}
