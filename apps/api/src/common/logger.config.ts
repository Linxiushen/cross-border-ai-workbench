import { LoggerModule } from 'nestjs-pino';
import { env } from './env';

export function requestPathForLog(url: string | undefined): string {
  return new URL(url ?? '/', 'http://localhost').pathname;
}

export const PinoLoggerModule = LoggerModule.forRootAsync({
  useFactory: () => {
    const e = env();
    return {
      pinoHttp: {
        level: e.LOG_LEVEL,
        autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
        customProps: (req: any) => ({ traceId: req.id, tenantId: req.user?.tenantId }),
        serializers: {
          req: (req) => ({
            id: req.id,
            method: req.method,
            url: requestPathForLog(req.url),
          }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
        transport: e.NODE_ENV === 'development'
          ? {
              target: 'pino-pretty',
              options: { colorize: true, singleLine: true, translateTime: 'HH:MM:ss.l' },
            }
          : undefined,
      },
    };
  },
});
