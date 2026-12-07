import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { projectPath } from '~/app/routes';

export const ProjectMembersHint = () => {
  const { t } = useTranslation('campaigns');
  const { projectId } = useParams();
  return (
    <p className="mt-2 text-xs text-neutral-500">
      <Trans
        t={t}
        i18nKey="assignAll.membersHint"
        components={{
          link: projectId ? (
            <Link
              to={`${projectPath(Number(projectId))}?tab=members`}
              className="text-brand-700 hover:underline"
            />
          ) : (
            <span />
          ),
        }}
      />
    </p>
  );
};
