import { isCompetitionPhase } from '~/utils/skillGroupLevels'

export type MemberNavItem = {
  name: string
  path: string
  icon: string
  children?: MemberNavItem[]
}

export type MemberNavSection = {
  id: string
  title: string
  items: MemberNavItem[]
}

type StaffNavItemDef = MemberNavItem & {
  /** Only admins see this item. Coaches never see it in the sidebar. */
  adminOnly?: boolean
  children?: Array<MemberNavItem & { adminOnly?: boolean }>
}

type StaffNavSectionDef = {
  id: string
  titleEs: string
  titleEn: string
  items: StaffNavItemDef[]
}

export const STAFF_DASHBOARD_PATH = '/member/staff/dashboard'

export function useMemberNav() {
  const route = useRoute()
  const user = useSupabaseUser()
  const { language } = useI18n()
  const { isAdmin, isStudent, isStaff, roleResolving } = useSiteProfile()
  const { activeParticipant, guardianProfile, loading: crewLoading } = useCrew()

  /** Beginner phases (1–3) and skaters with no phase do not get competitions. */
  const competitionsOpen = computed(() => {
    const phase = activeParticipant.value?.skillGroupName || guardianProfile.value?.skillGroupName
    return !crewLoading.value && isCompetitionPhase(phase)
  })

  const es = computed(() => language.value === 'es')

  const studentNav = computed((): MemberNavItem[] => [
    {
      name: es.value ? 'Clases' : 'Classes',
      path: '/member/student/classes',
      icon: 'calendar',
    },
    {
      name: es.value ? 'Familia' : 'Family',
      path: '/member/student/profile',
      icon: 'user',
    },
    {
      name: es.value ? 'Mis tokens' : 'My tokens',
      path: '/member/student/account',
      icon: 'token',
    },
    {
      name: es.value ? 'Progreso' : 'Progress',
      path: '/member/student/progress',
      icon: 'chart',
    },
    {
      name: es.value ? 'Programa' : 'Program',
      path: '/member/student/training-program',
      icon: 'skate-program',
    },
    ...(competitionsOpen.value
      ? [{
          name: es.value ? 'Competencias' : 'Competitions',
          path: '/member/student/competition',
          icon: 'flag',
        }]
      : []),
  ])

  /** Flat tabs kept for students (and any layout still using navItems). */
  const coachNav = computed((): MemberNavItem[] => [
    {
      name: es.value ? 'Planes' : 'Plans',
      path: '/member/coach/plans',
      icon: 'coaching',
    },
    {
      name: es.value ? 'Trucos' : 'Library',
      path: '/member/coach/library',
      icon: 'skills',
    },
    {
      name: es.value ? 'Alumnos' : 'Students',
      path: '/member/coach/students',
      icon: 'skills',
    },
    {
      name: es.value ? 'Evaluar' : 'Evaluations',
      path: '/member/coach/evaluations',
      icon: 'clipboard',
    },
    {
      name: es.value ? 'Perfil' : 'Profile',
      path: '/member/coach/profile',
      icon: 'user',
    },
  ])

  const adminNav = computed((): MemberNavItem[] => [
    {
      name: es.value ? 'Horarios' : 'Scheduling',
      path: '/member/admin/scheduling',
      icon: 'calendar',
    },
    {
      name: 'Admin',
      path: '/member/admin/finance/students',
      icon: 'chart',
    },
    {
      name: es.value ? 'Competencias' : 'Competitions',
      path: '/member/admin/competitions',
      icon: 'flag',
    },
    {
      name: es.value ? 'Academia' : 'Academy',
      path: '/member/admin/academy',
      icon: 'star',
    },
  ])

  const staffDashboardItem = computed((): MemberNavItem => ({
    name: 'Dashboard',
    path: STAFF_DASHBOARD_PATH,
    icon: 'grid',
  }))

  const staffSidebarDefs = computed((): StaffNavSectionDef[] => {
    const skatersPath = isAdmin.value
      ? '/member/admin/academy/users'
      : '/member/coach/students'
    const coachesPath = isAdmin.value
      ? '/member/admin/scheduling/coaches'
      : '/coach/availability'

    return [
      {
        id: 'scheduling',
        titleEs: 'Scheduling',
        titleEn: 'Scheduling',
        items: [
          {
            name: es.value ? 'Calendario' : 'Calendar',
            path: '/member/admin/scheduling/calendar',
            icon: 'calendar',
            adminOnly: true,
          },
          {
            name: es.value ? 'Coaches' : 'Coaches',
            path: coachesPath,
            icon: 'users',
          },
          {
            name: es.value ? 'Actividad' : 'Activity',
            path: '/member/admin/scheduling/coach-activity',
            icon: 'chart',
            adminOnly: true,
          },
          {
            name: es.value ? 'Sesiones' : 'Sessions',
            path: '/member/staff/sessions',
            icon: 'clipboard',
            children: [
              {
                name: es.value ? 'Evaluación' : 'Evaluation',
                path: '/member/coach/evaluations',
                icon: 'check',
              },
            ],
          },
        ],
      },
      {
        id: 'skate-program',
        titleEs: 'Skate Program',
        titleEn: 'Skate Program',
        items: [
          {
            name: es.value ? 'Programas' : 'Programs',
            path: '/member/coach/library',
            icon: 'skate-program',
          },
          {
            name: es.value ? 'Bolsa de trucos' : 'Bag of Tricks',
            path: '/member/coach/tricks',
            icon: 'skills',
          },
          {
            name: es.value ? 'Fuerza' : 'Strength',
            path: '/member/coach/strength',
            icon: 'skills',
          },
          {
            name: es.value ? 'Competencias' : 'Competitions',
            path: '/member/admin/competitions',
            icon: 'flag',
          },
        ],
      },
      {
        id: 'academy',
        titleEs: 'Academy',
        titleEn: 'Academy',
        items: [
          {
            name: 'Alianzas',
            path: '/member/admin/alliances',
            icon: 'star',
            adminOnly: true,
          },
          {
            name: es.value ? 'Estudiantes' : 'Students',
            path: skatersPath,
            icon: 'users',
          },
          {
            name: 'Admin',
            path: '/member/admin/finance/students',
            icon: 'chart',
            adminOnly: true,
          },
          {
            name: es.value ? 'Noticias' : 'News',
            path: '/member/admin/academy/news',
            icon: 'news',
            adminOnly: true,
          },
        ],
      },
      {
        id: 'niikskate',
        titleEs: 'NiikSkate',
        titleEn: 'NiikSkate',
        items: [
          {
            name: 'Skateshop',
            path: '/member/admin/skate-products',
            icon: 'store',
            adminOnly: true,
            children: [
              {
                name: es.value ? 'Catálogo' : 'Catalog',
                path: '/member/admin/skate-catalog',
                icon: 'clipboard',
                adminOnly: true,
              },
              {
                name: es.value ? 'Inventario' : 'Inventory',
                path: '/member/admin/skate-inventory',
                icon: 'chart',
                adminOnly: true,
              },
            ],
          },
          {
            name: 'Skateramps',
            path: '/member/admin/skateramps',
            icon: 'skate-program',
            adminOnly: true,
            children: [
              {
                name: es.value ? 'Solicitudes' : 'Requests',
                path: '/member/admin/skateramp-requests',
                icon: 'check',
                adminOnly: true,
              },
            ],
          },
        ],
      },
    ]
  })

  const staffNavSections = computed((): MemberNavSection[] => {
    if (!user.value || !isStaff.value) return []
    return staffSidebarDefs.value
      .map(section => ({
        id: section.id,
        title: es.value ? section.titleEs : section.titleEn,
        items: section.items
          .filter(item => !item.adminOnly || isAdmin.value)
          .map(({ name, path, icon, children }) => ({
            name,
            path,
            icon,
            children: children
              ?.filter(child => !child.adminOnly || isAdmin.value)
              .map(({ name: childName, path: childPath, icon: childIcon }) => ({
                name: childName,
                path: childPath,
                icon: childIcon,
              })),
          })),
      }))
      .filter(section => section.items.length > 0)
  })

  const usesStaffSidebar = computed(() => Boolean(user.value && isStaff.value))

  const navItems = computed(() => {
    // Staff use the grouped sidebar; flat tabs are for students only, never while the role is unknown.
    if (!user.value || !isStudent.value) return []
    return studentNav.value
  })

  const isActive = (path: string) => {
    if (path === STAFF_DASHBOARD_PATH) {
      return route.path === STAFF_DASHBOARD_PATH
    }
    if (path === '/member/student/classes' && (route.path === '/classes' || route.path.startsWith('/member/student/classes'))) return true
    if (path === '/member/student/profile' && route.path.startsWith('/member/student/profile')) return true
    if (path === '/member/student/progress' && route.path.startsWith('/member/student/progress')) return true
    if (path === '/member/coach/students' && route.path.startsWith('/member/coach/students')) return true
    if (path === '/member/coach/evaluations' && route.path.startsWith('/member/coach/evaluations')) return true
    // Finanzas owns its own tab bar, so any sub-route keeps the sidebar item active.
    if (
      path === '/member/admin/finance'
      && (route.path.startsWith('/member/admin/finance')
        || route.path.startsWith('/member/admin/payments'))
    ) return true
    // Programs = skill_groups library
    if (path === '/member/coach/library' && route.path.startsWith('/member/coach/library')) return true
    if (path === '/member/coach/tricks' && route.path.startsWith('/member/coach/tricks')) return true
    if (path === '/member/coach/strength' && route.path.startsWith('/member/coach/strength')) return true
    if (path === '/member/admin/competitions' && route.path.startsWith('/member/admin/competitions')) return true
    if (path === '/member/coach/profile' && route.path.startsWith('/member/coach/profile')) return true
    if (path === '/coach/availability' && route.path.startsWith('/coach/availability')) return true
    if (path === '/member/admin/academy/dashboard' && route.path.startsWith('/member/admin/academy/dashboard')) return true
    if (path === '/member/admin/finance/students' && route.path.startsWith('/member/admin/finance')) return true
    if (path === '/member/admin/academy/users' && route.path.startsWith('/member/admin/academy/users')) return true
    if (path === '/member/admin/skate-products' && (route.path.startsWith('/member/admin/skate-products') || route.path.startsWith('/dashboard/store'))) return true
    if (path === '/member/admin/skateramps' && route.path.startsWith('/member/admin/skateramps')) return true
    if (path === '/dashboard/store' && route.path.startsWith('/dashboard/store')) return true
    return route.path === path || route.path.startsWith(`${path}/`)
  }

  return {
    studentNav,
    coachNav,
    adminNav,
    staffDashboardItem,
    staffNavSections,
    usesStaffSidebar,
    roleResolving,
    navItems,
    isActive,
  }
}
