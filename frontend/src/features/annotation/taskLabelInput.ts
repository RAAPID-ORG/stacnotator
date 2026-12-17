import { DIGIT_INPUT_TIMEOUT_MS } from '~/shared/utils/constants';
import { reveal } from './components/FormFields';
import { campaignState } from './stores/campaign';
import { currentTask, useTasksStore } from './stores/tasks';
import { useWorkStore } from './stores/work';

let pending: { taskId: number; digit: string; timer: ReturnType<typeof setTimeout> } | undefined;

export function clearDigitBuffer(): void {
  clearTimeout(pending?.timer);
  pending = undefined;
}

export function commitDigits(): void {
  if (!pending) return;
  const { taskId, digit } = pending;
  clearDigitBuffer();
  if (currentTask()?.id === taskId) selectPosition(Number(digit));
}

function selectPosition(position: number): void {
  const { campaign, workMode } = campaignState();
  const label = campaign.settings.labels[position - 1];
  if (!label || workMode !== 'tasks' || useTasksStore.getState().isSubmitting) return;
  const work = useWorkStore.getState();
  work.setSelectedLabelId(work.selectedLabelId === label.id ? null : label.id);
  reveal(document.querySelector<HTMLElement>(`[data-task-labels] [data-label-id="${label.id}"]`));
}

export function handleDigitInput(digit: string): void {
  const task = currentTask();
  if (!task || useTasksStore.getState().isSubmitting) return;
  const first = pending?.taskId === task.id ? pending.digit : '';
  clearDigitBuffer();
  if (first || Number(digit) * 10 > campaignState().campaign.settings.labels.length) {
    selectPosition(Number(first + digit));
    return;
  }

  pending = { taskId: task.id, digit, timer: setTimeout(commitDigits, DIGIT_INPUT_TIMEOUT_MS) };
}
