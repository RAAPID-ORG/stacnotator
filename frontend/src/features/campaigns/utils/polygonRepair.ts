import i18n from '~/shared/i18n';
import { useLayoutStore } from '~/shared/stores/layout.store';

const t = i18n.getFixedT(null, 'campaigns');

export async function withPolygonRepair<T>(
  upload: (repair: boolean) => Promise<T>
): Promise<T | undefined> {
  try {
    return await upload(false);
  } catch (error) {
    const detail = error && typeof error === 'object' && 'detail' in error && error.detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      !('code' in detail && detail.code === 'polygon_repair_required') ||
      !('count' in detail && typeof detail.count === 'number') ||
      !('first_feature' in detail && typeof detail.first_feature === 'number')
    ) {
      throw error;
    }
    const confirmed = await useLayoutStore.getState().showConfirmDialog({
      title: t('polygonRepair.title'),
      description: t('polygonRepair.description', {
        total: detail.count,
        first: detail.first_feature + 1,
      }),
      confirmText: t('polygonRepair.confirm'),
      cancelText: i18n.t('actions.cancel'),
      isWarning: true,
    });
    if (confirmed) return upload(true);
  }
}
