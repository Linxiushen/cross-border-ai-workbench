import { Subject, Subscription } from 'rxjs';

/**
 * 站内通知事件总线 —— 单进程内存版.
 *
 * NotificationService.push() 写完一条新通知后,调用 notificationBus.emit() 把事件
 * 广播给所有在 NotificationSseController 中订阅了 (tenantId, userId|*) 的 SSE 连接.
 *
 * 多进程部署需要替换为 Redis Pub/Sub 或者数据库 LISTEN/NOTIFY,这里先用本地 Subject
 * 兼容现网单容器场景.
 *
 * 注意: 把 bus 和事件类型放在独立文件里,是为了避免 notification.service.ts 与
 * notification-sse.controller.ts 之间出现循环引用导致的 Nest DI 解析失败.
 */
export interface NotificationEvent {
  id: string;
  tenantId: string;
  userId: string | null;
  kind: string;
  title: string;
  body?: string | null;
  actionUrl?: string | null;
  createdAt: string;
}

class NotificationBus {
  private readonly subject = new Subject<NotificationEvent>();

  emit(event: NotificationEvent) {
    this.subject.next(event);
  }

  subscribeFor(
    tenantId: string,
    userId: string,
    handler: (e: NotificationEvent) => void,
  ): Subscription {
    return this.subject.subscribe((evt) => {
      if (evt.tenantId !== tenantId) return;
      // userId === null 是租户级广播,所有该租户用户都收
      if (evt.userId && evt.userId !== userId) return;
      handler(evt);
    });
  }
}

export const notificationBus = new NotificationBus();
