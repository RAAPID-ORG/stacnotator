import { DIGIT_INPUT_TIMEOUT_MS } from '~/shared/utils/constants';
import { reveal } from './components/FormFields';
import { campaignState } from './stores/campaign';
import { currentTask, useTasksStore } from './stores/tasks';
import { useWorkStore } from './stores/work';

let digits = '';
let cancel: (() => void) | undefined;

export function clearDigitBuffer(): void {
  cancel?.();
  cancel = undefined;
  digits = '';
}

export function commitDigits(): void {
  if (!digits) return;
  const position = Number(digits);
  clearDigitBuffer();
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
  digits += digit;
  if (
    digits.length === 2 ||
    Number(digits) * 10 > campaignState().campaign.settings.labels.length
  ) {
    commitDigits();
    return;
  }

  const timer = setTimeout(commitDigits, DIGIT_INPUT_TIMEOUT_MS);
  const unsubscribe = useTasksStore.subscribe((state) => {
    if (state.isSubmitting || currentTask()?.id !== task.id) clearDigitBuffer();
  });
  cancel = () => {
    clearTimeout(timer);
    unsubscribe();
  };
}
