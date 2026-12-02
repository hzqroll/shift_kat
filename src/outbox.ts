import {
  channels, type DeliveryOutcome, type Engine, type Notice, type Channel,
} from './engine.js';

export type Receivers = Record<Channel, (notice: Notice) => DeliveryOutcome>;

export function dispatch(engine: Engine, receivers: Receivers): void {
  for (const channel of channels) {
    for (let notice = engine.claim(channel); notice; notice = engine.claim(channel)) {
      let result: DeliveryOutcome;
      try {
        result = receivers[channel](notice);
      } catch (error) {
        engine.finish(notice.questionId, channel, 'unknown');
        throw error;
      }
      engine.finish(notice.questionId, channel, result);
    }
  }
}
