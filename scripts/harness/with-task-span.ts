import { trace, type Span } from '@opentelemetry/api';

const tracer = trace.getTracer('lab4-harness');

/**
 * Один прогін задачі = один батьківський спан = один trace_id у журналі.
 * Використовує @opentelemetry/api@1.10.0 (startActiveSpan / spanContext().traceId / end()).
 */
export async function withTaskSpan<T>(
  taskId: string,
  fn: (traceId: string) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan('invoke_workflow lab4-task', async (span: Span) => {
    span.setAttribute('gen_ai.workflow.name', 'lab4-task');
    span.setAttribute('lab4.task_id', taskId);
    try {
      return await fn(span.spanContext().traceId);
    } finally {
      span.end();
    }
  });
}
