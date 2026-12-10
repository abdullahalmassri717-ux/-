import React, { useMemo } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { hasBackButton, parentPathFor, previousInAppPath, recordVisit, titleForPath } from '../../lib/backNav';

// A clear «رجوع» button under the top bar, on every inner page of the teacher,
// school and admin areas. It stays in view while the page scrolls, because the
// app installed on the iPhone home screen has no browser back button.
const BackBar: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const navType = useNavigationType();
  const fullPath = location.pathname + location.search;
  // Worked out while drawing, so the label is right from the first frame.
  const prev = useMemo(() => {
    recordVisit(fullPath, navType === 'PUSH');
    return previousInAppPath();
  }, [location.key]);

  if (!hasBackButton(location.pathname)) return null;

  const target = prev ?? parentPathFor(location.pathname);
  const targetTitle = titleForPath(target.split(/[?#]/)[0]);

  const goBack = () => {
    if (prev) navigate(-1);
    // Nothing earlier in the app: go up, in place of this page, so the next
    // «رجوع» keeps climbing instead of bouncing between two pages.
    else navigate(target, { replace: true });
  };

  return (
    <div className="back-bar bg-white/95 backdrop-blur-sm border-b border-slate-200 print:hidden">
      <div className="px-3 sm:px-6 py-1.5 flex items-center">
        <button
          type="button"
          onClick={goBack}
          aria-label={`رجوع إلى ${targetTitle}`}
          className="flex items-center gap-2 min-h-[40px] max-w-full pr-2.5 pl-4 rounded-xl bg-[#E8F0F8] hover:bg-[#d9e6f3] text-[#1E3A5F] border border-blue-200 cursor-pointer active:scale-95 transition-all"
        >
          <span className="w-7 h-7 shrink-0 rounded-full bg-[#1E3A5F] text-white flex items-center justify-center">
            <ArrowRight className="w-4 h-4 ltr:rotate-180" strokeWidth={2.75} />
          </span>
          <span className="text-sm font-extrabold shrink-0">رجوع</span>
          <span className="text-xs font-medium text-slate-500 truncate min-w-0">إلى {targetTitle}</span>
        </button>
      </div>
    </div>
  );
};

export default BackBar;
