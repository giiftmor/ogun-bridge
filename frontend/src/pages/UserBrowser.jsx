import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Search, User, UserCircle, Key, Users, Shield, Clock, Mail,
  CheckCircle, XCircle, ExternalLink, Copy, Loader2, RefreshCw, AlertCircle,
  Terminal, MoreHorizontal, Plus, Server, Play, Cloud, Network, ArrowLeft, Edit3, Trash2,
  Download, Upload,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonList } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, ConfirmDialog } from '@/components/ui/dialog'
import { useDebounce } from '@/hooks/useDebounce'
import toast from 'react-hot-toast'
import { apiClient } from '@/services/api'
import { OnboardingWizard } from '@/components/OnboardingWizard'
import { translateError } from '@/utils/errorTranslator'
import { RequireRole } from '@/components/RequireRole'
import { useAppStore } from '@/store/useAppStore'

const SERVICE_ICONS = {
  mail: Mail, vpn: Shield, media: Play, cloud: Cloud, key: Key,
}

function describeError(error) {
  const translated = translateError(error)
  return translated.matched ? translated.message : (error?.message || translated.originalError)
}

export function UserBrowser() {
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedUser, setSelectedUser] = useState(null)
  const [activeTab, setActiveTab] = useState('profile')
  const [confirmDialog, setConfirmDialog] = useState({ open: false, title: '', description: '', onConfirm: null })
  const [passwordMenuOpen, setPasswordMenuOpen] = useState(false)
  const [verifyPassword, setVerifyPassword] = useState('')
  const [verifyResult, setVerifyResult] = useState(null)
  const [showAddService, setShowAddService] = useState(false)
  const [selectedService, setSelectedService] = useState('')
  const [showCreateUser, setShowCreateUser] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [editingUser, setEditingUser] = useState(false)
  const [editName, setEditName] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [showImportDialog, setShowImportDialog] = useState(false)
  const [importResults, setImportResults] = useState(null)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const [isMobile, setIsMobile] = useState(false)
  const [touchStart, setTouchStart] = useState(null)
  const [touchEnd, setTouchEnd] = useState(null)

  const queryClient = useQueryClient()
  const debouncedSearch = useDebounce(searchTerm, 300)
  const MIN_SWIPE_DISTANCE = 50

  useEffect(() => {
    const checkMobile = () => {
      const sidebarWidth = sidebarOpen ? 220 : 52
      setIsMobile(window.innerWidth - sidebarWidth < 640)
    }
    checkMobile()
    window.addEventListener('resize', checkMobile)
    return () => window.removeEventListener('resize', checkMobile)
  }, [sidebarOpen])

  const handleTouchStart = (e) => {
    setTouchStart(e.targetTouches[0].clientX)
  }

  const handleTouchMove = (e) => {
    setTouchEnd(e.targetTouches[0].clientX)
  }

  const handleTouchEnd = () => {
    if (!touchStart || !touchEnd) return
    const distance = touchStart - touchEnd
    const isLeftSwipe = distance > MIN_SWIPE_DISTANCE
    const isRightSwipe = distance < -MIN_SWIPE_DISTANCE
    if (isLeftSwipe && selectedUser) {
      setSelectedUser(null)
      setActiveTab('profile')
    }
    setTouchStart(null)
    setTouchEnd(null)
  }

  // Swipe gesture for mobile drill-down
  const handleSwipeBack = () => {
    if (isMobile && selectedUser) {
      setSelectedUser(null)
      setActiveTab('profile')
    }
  }

  useEffect(() => {
    if (!passwordMenuOpen) return
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        setPasswordMenuOpen(false)
      }
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [passwordMenuOpen])

  useEffect(() => {
  }, [activeTab])

  useEffect(() => {
  }, [selectedUser])

  const { data: users, isLoading, error: usersError } = useQuery({
    queryKey: ['users', debouncedSearch],
    queryFn: () => apiClient.getUsers({ search: debouncedSearch }),
  })

  const { data: profile, isLoading: loadingProfile } = useQuery({
    queryKey: ['user-profile', selectedUser?.username],
    queryFn: () => apiClient.getUserProfile(selectedUser.username),
    enabled: !!selectedUser?.username,
  })

  const { data: userGroups = [] } = useQuery({
    queryKey: ['user-groups', selectedUser?.username],
    queryFn: () => apiClient.getGroups({ member: selectedUser.username }),
    enabled: !!selectedUser?.username,
  })

  const { data: passwordHistory = [] } = useQuery({
    queryKey: ['password-history', selectedUser?.username],
    queryFn: () => apiClient.getPasswordHistory(selectedUser.username),
    enabled: !!selectedUser?.username,
  })

  const { data: allServices = [] } = useQuery({
    queryKey: ['services-list'],
    queryFn: () => apiClient.getServicesList(),
  })

  const { data: rbacUsers = [] } = useQuery({
    queryKey: ['rbac-users-ogun'],
    queryFn: () => apiClient.getRbacUsers('ogun'),
  })

  // const { data: auditLogs = [] } = useQuery({
  //   queryKey: ['user-audit', selectedUser?.username],
  //   queryFn: () => apiClient.getAuditLogs({ username: selectedUser.username, limit: 50 }),
  //   enabled: !!selectedUser?.username,
  // })

  const { data: expiration } = useQuery({
    queryKey: ['password-expiration', selectedUser?.username],
    queryFn: () => apiClient.getPasswordExpiration(selectedUser.username),
    enabled: !!selectedUser?.username,
  })

  const forceResetMutation = useMutation({
    mutationFn: (username) => apiClient.forcePasswordReset(username),
    onSuccess: (data) => {
      if (data.locked === true) { toast.success(`Locked. Link sent to ${data.email}.`) }
      else { toast.error(`Link sent to ${data.email}. Account was not locked — check the logs.`) }
    },
    onError: (error) => toast.error(describeError(error)),
  })

  const inviteUserMutation = useMutation({
    mutationFn: (username) => apiClient.inviteUser(username),
    onSuccess: (data) => {
      toast.success(`Link sent to ${data.email}.`)
    },
    onError: (error) => toast.error(describeError(error)),
  })

  const createUserMutation = useMutation({
    mutationFn: (data) => apiClient.createUser(data),
    onSuccess: () => { toast.success('User created'); setShowCreateUser(false); queryClient.invalidateQueries(['users']) },
    onError: (err) => toast.error(err.message),
  })

  const updateUserMutation = useMutation({
    mutationFn: ({ id, data }) => apiClient.updateUser(id, data),
    onSuccess: () => { toast.success('User updated'); setEditingUser(false); queryClient.invalidateQueries(['users']); queryClient.invalidateQueries(['user-profile', selectedUser?.username]) },
    onError: (err) => toast.error(err.message),
  })

  const deleteUserMutation = useMutation({
    mutationFn: (id) => apiClient.deleteUser(id),
    onSuccess: () => { toast.success('User deleted'); setSelectedUser(null); queryClient.invalidateQueries(['users']) },
    onError: (err) => toast.error(err.message),
  })

  const generateTempPasswordMutation = useMutation({
    mutationFn: (username) => apiClient.generateTempPassword(username),
    onSuccess: (data) => {
      if (data.success || data.email_sent) { toast.success(`Temporary password sent to ${data.email}`) }
      else { toast.error(data.message || 'Failed to generate password') }
    },
    onError: (error) => toast.error(translateError(error).message),
  })

  const exportCSVMutation = useMutation({
    mutationFn: () => apiClient.exportUsersCSV(),
    onSuccess: (blob) => {
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `users-${new Date().toISOString().split('T')[0]}.csv`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
      toast.success('Users exported to CSV')
    },
    onError: (err) => toast.error(err.message),
  })

  const importCSVMutation = useMutation({
    mutationFn: (rows) => apiClient.importUsersCSV(rows),
    onSuccess: (data) => {
      setImportResults(data)
      queryClient.invalidateQueries(['users'])
      toast.success(`Imported ${data.successful} of ${data.total} users`)
    },
    onError: (err) => toast.error(err.message),
  })

  const addUserToGroupMutation = useMutation({
    mutationFn: async ({ username, groups }) => {
      const results = await Promise.all(
        groups.map(groupName =>
          apiClient.addUserToGroup(username, groupName).then(r => ({ ...r, groupName }))
        )
      )
      return results
    },
    onSuccess: (results) => {
      const added = results.filter(r => !r.alreadyMember)
      if (added.length > 0) toast.success(`Added to ${added.length} group(s)`)
      setShowAddService(false)
      setSelectedService('')
      queryClient.invalidateQueries(['user-groups', selectedUser?.username])
      queryClient.invalidateQueries(['user-profile', selectedUser?.username])
    },
    onError: (error) => toast.error(error.message),
  })

  const verifyMutation = useMutation({
    mutationFn: ({ username, password }) => apiClient.verifyLdapPassword(username, password),
    onSuccess: (data) => setVerifyResult(data),
    onError: (error) => setVerifyResult({ valid: false, message: error.message }),
  })

  const serviceOptions = allServices
    .filter(s => {
      const userServiceNames = profile?.services?.map(ps => ps.name) || []
      return !userServiceNames.includes(s.service_name)
    })

  const handleAddServiceSubmit = () => {
    const svc = allServices.find(s => s.id.toString() === selectedService)
    if (!svc || !svc.groups?.length) {
      toast.error('No groups found for this service')
      return
    }
    addUserToGroupMutation.mutate({ username: selectedUser.username, groups: svc.groups })
  }

  const handleVerify = (e) => {
    e.preventDefault()
    if (selectedUser && verifyPassword) {
      verifyMutation.mutate({ username: selectedUser.username, password: verifyPassword })
    }
  }

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text)
    toast.success('Copied to clipboard')
  }

  return (
    <div className="space-y-6">
        <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Users</h1>
          <p className="text-muted-foreground mt-2">Browse and manage user profiles</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => exportCSVMutation.mutate()} disabled={exportCSVMutation.isPending}>
            <Download className="h-4 w-4 mr-2" />Export
          </Button>
          <Button variant="outline" onClick={() => { setShowImportDialog(true); setImportResults(null) }}>
            <Upload className="h-4 w-4 mr-2" />Import
          </Button>
          <RequireRole roles={['admin', 'password_manager']}>
            <Button variant="outline" onClick={() => setShowOnboarding(true)}>
              <Plus className="h-4 w-4 mr-2" />Onboard User
            </Button>
          </RequireRole>
          <RequireRole roles={['admin', 'password_manager']}>
            <Button onClick={() => setShowCreateUser(true)}>
              <Plus className="h-4 w-4 mr-2" />Create User
            </Button>
          </RequireRole>
        </div>
      </div>

      {/* Desktop: 4-column split panel */}
      {!isMobile && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          {/* Left Panel - User List */}
          <Card className="md:col-span-1">
            <CardContent className="p-0">
              <div className="px-4 pb-4">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-10 mt-2"
                  />
                </div>
              </div>
              {isLoading ? (
                <div className="p-4 space-y-2"><SkeletonList items={8} /></div>
              ) : (
                <div className="max-h-[600px] overflow-y-auto">
                  {users?.map((user) => (
                    <button
                      key={user.id}
                      onClick={() => { setSelectedUser(user); setActiveTab('profile') }}
                      className={`w-full text-left px-4 py-3 border-b last:border-b-0 hover:bg-muted/50 transition-colors ${
                        selectedUser?.id === user.id ? 'bg-muted' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-sm truncate">{user.name || user.username}</p>
                          <p className="text-xs text-muted-foreground truncate">{user.username}</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!user.isActive && <Badge variant="neutral" className="text-xs">Inactive</Badge>}
                          {!user.hasPassword ? (
                            <Badge variant="neutral" className="text-xs">No PW</Badge>
                          ) : (
                            <Badge variant="ghost" className="text-xs">OK</Badge>
                          )}
                        </div>
                      </div>
                    </button>
                  ))}
                  {users?.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground">No users found</div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {usersError && (
            <div className="flex items-center gap-2 p-4 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-sm text-sm text-red-700 dark:text-red-300 md:col-span-3">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load users: {usersError.message}</span>
            </div>
          )}

          {/* Right Panel - User Detail with Tabs */}
          <div className="md:col-span-3 space-y-6">
            {!selectedUser ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12">
                  <User className="h-12 w-12 text-muted-foreground mb-4" />
                  <p className="text-muted-foreground">Select a user from the list to view details</p>
                </CardContent>
              </Card>
            ) : (
              <>
                <button
                  onClick={() => setSelectedUser(null)}
                  className="lg:hidden flex items-center gap-1 text-[13px] text-accent hover:text-accent-hover mb-3 transition-colors"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Back to user list
                </button>
                <Tabs key={selectedUser.id} value={activeTab} onValueChange={(value) => { setActiveTab(value); setPasswordMenuOpen(false) }}>
                  <div className="overflow-x-auto">
                    <TabsList className="w-full min-w-[400px] grid grid-cols-3">
                      <TabsTrigger value="profile"><User className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">Profile</span><span className="sm:hidden">Profile</span></TabsTrigger>
                      <TabsTrigger value="password"><Key className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">Password</span><span className="sm:hidden">PW</span></TabsTrigger>
                      <TabsTrigger value="services"><Server className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">Services</span><span className="sm:hidden">Svc</span></TabsTrigger>
                    </TabsList>
                  </div>

                  {/* Tab 1: Profile */}
                  <TabsContent value="profile" className="space-y-6">
                    {loadingProfile ? <SkeletonCard /> : (
                    <Card>
                      <CardHeader>
                        <CardTitle className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <UserCircle className="h-8 w-8 text-primary" />
                            <div>
                              <span className="text-2xl">{profile?.name || selectedUser.username}</span>
                              <p className="text-sm text-muted-foreground font-normal">{selectedUser.username}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button variant="outline" size="sm" onClick={() => { setEditingUser(true); setEditName(profile?.name || selectedUser.username || ''); setEditEmail(profile?.email || '') }}>
                              <Edit3 className="h-3.5 w-3.5 mr-1" />Edit
                            </Button>
                            <Badge variant={selectedUser.isActive !== false ? 'default' : 'secondary'}>
                              {selectedUser.isActive !== false ? 'Active' : 'Inactive'}
                            </Badge>
                          </div>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {editingUser ? (
                          <div className="space-y-4">
                            <div className="space-y-2">
                              <Label htmlFor="editName">Name</Label>
                              <Input id="editName" value={editName} onChange={e => setEditName(e.target.value)} />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="editEmail">Email</Label>
                              <Input id="editEmail" value={editEmail} onChange={e => setEditEmail(e.target.value)} />
                            </div>
                            <div className="flex gap-2">
                              <Button size="sm" onClick={() => updateUserMutation.mutate({ id: selectedUser.id, data: { name: editName, email: editEmail } })}>
                                Save
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => setEditingUser(false)}>Cancel</Button>
                            </div>
                            <div className="flex gap-2 pt-2 border-t">
                              <Button variant="ghost" size="sm" onClick={() => setConfirmDialog({
                                open: true, title: selectedUser.isActive !== false ? 'Deactivate User' : 'Activate User',
                                description: `${selectedUser.isActive !== false ? 'Deactivate' : 'Activate'} ${selectedUser.username}?`,
                                onConfirm: () => { updateUserMutation.mutate({ id: selectedUser.id, data: { is_active: selectedUser.isActive === false } }); setConfirmDialog({ open: false }) }
                              })}>
                                {selectedUser.isActive !== false ? 'Deactivate' : 'Activate'}
                              </Button>
                              <RequireRole roles={['admin']}>
                                <Button variant="destructive" size="sm" onClick={() => setConfirmDialog({
                                  open: true, title: 'Delete User',
                                  description: `Permanently delete ${selectedUser.username}? This cannot be undone.`,
                                  onConfirm: () => { deleteUserMutation.mutate(selectedUser.id); setConfirmDialog({ open: false }) }
                                })}>
                                  <Trash2 className="h-3.5 w-3.5 mr-1" />Delete
                                </Button>
                              </RequireRole>
                            </div>
                          </div>
                        ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div className="space-y-4">
                            <DetailRow label="Username" value={profile?.username} />
                            <DetailRow label="Employee Number" value={profile?.employeeNumber} />
                            <DetailRow label="Email" value={profile?.email} />
                            <DetailRow label="Alternate Email" value={profile?.altEmail} />
                          </div>
                          <div className="space-y-4">
                            <DetailRow label="Status" value={
                              <Badge variant={selectedUser.isActive !== false ? 'default' : 'secondary'}>
                                {selectedUser.isActive !== false ? 'Active' : 'Inactive'}
                              </Badge>
                            } />
                            <DetailRow label="Last Password Change" value={
                              profile?.password?.lastChanged
                                ? new Date(profile.password.lastChanged).toLocaleDateString()
                                : 'N/A'
                            } />
                            <DetailRow label="Account Created" value={
                              profile?.created ? new Date(profile.created).toLocaleDateString() : 'N/A'
                            } />
                            <DetailRow label="Last Login" value={
                              profile?.lastLogin ? new Date(profile.lastLogin).toLocaleDateString() : 'N/A'
                            } />
                            <DetailRow label="Role" value={
                              (() => {
                                const rbacEntry = rbacUsers.find(u => u.email === profile?.email || u.oidc_sub === profile?.sub)
                                if (!rbacEntry) return '—'
                                return (
                                  <div className="flex items-center gap-1.5">
                                    <Badge variant="default">{rbacEntry.role_name || 'viewer'}</Badge>
                                    {rbacEntry.matchedGroup && (
                                      <span className="text-[11px] text-tertiary" title={`Matched via group: ${rbacEntry.matchedGroup}`}>
                                        via {rbacEntry.matchedGroup}
                                      </span>
                                    )}
                                  </div>
                                )
                              })()
                            } />
                          </div>
                        </div>
                        )}
                        {profile?.groups?.length > 0 && (
                          <div className="mt-6 pt-6 border-t">
                            <p className="text-sm font-medium mb-3">Groups</p>
                            <div className="flex flex-wrap gap-2">
                              {profile.groups.map(group => (
                                <Badge key={group} variant="ghost">{group}</Badge>
                              ))}
                            </div>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                    )}
                  </TabsContent>

                  {/* Tab 2: Password */}
                  <TabsContent value="password" className="space-y-6">
                    <Card>
                      <CardHeader>
                        <CardTitle>Password Management</CardTitle>
                        <CardDescription>Manage password, reset, or verify for {selectedUser.username}</CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-6">
                        <div className="flex items-center justify-between p-4 border rounded">
                          <div>
                            <p className="font-medium">Password Status</p>
                            <p className="text-sm text-muted-foreground">
                              {profile?.password?.hasPassword ? 'Active' : 'Not set'}
                            </p>
                          </div>
                          {profile?.password?.hasPassword ? (
                            <Badge variant="ghost" className="border-green-500 text-green-600">
                              <CheckCircle className="h-3 w-3 mr-1" />Active
                            </Badge>
                          ) : (
                            <Badge variant="danger"><XCircle className="h-3 w-3 mr-1" />None</Badge>
                          )}
                        </div>

                        {expiration && (
                          <div className="p-4 border rounded">
                            <p className="text-sm font-medium">Expiration</p>
                            <p className="text-sm text-muted-foreground">
                              Expires: {new Date(expiration.expiration).toLocaleDateString()}
                              {expiration.expires && ` (${Math.ceil((new Date(expiration.expiration) - new Date()) / (1000 * 60 * 60 * 24))} days remaining)`}
                            </p>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2">
                          <RequireRole roles={['admin', 'password_manager']}>
                            <Button onClick={() => setConfirmDialog({
                              open: true, title: 'Send set-password link',
                              description: `Send a set-password link to ${profile?.altEmail || profile?.email || selectedUser.username}?`,
                              onConfirm: () => { inviteUserMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                            })} disabled={inviteUserMutation.isPending}>
                              {inviteUserMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Mail className="h-4 w-4 mr-2" />}
                              Send set-password link
                            </Button>
                          </RequireRole>
                          <RequireRole roles={['admin', 'password_manager']}>
                            <Button variant="ghost" onClick={() => setConfirmDialog({
                              open: true, title: 'Force reset',
                              description: "This signs the user out everywhere and locks their account. They'll get a 24-hour link to set a new password.",
                              onConfirm: () => { forceResetMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                            })} disabled={forceResetMutation.isPending}>
                              {forceResetMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
                              Force reset
                            </Button>
                          </RequireRole>
                          <RequireRole roles={['admin', 'password_manager']}>
                            <div className="relative">
                              <Button variant="icon-only" size="icon" aria-label="More password actions" aria-haspopup="menu" aria-expanded={passwordMenuOpen} onClick={() => setPasswordMenuOpen((open) => !open)}>
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                              {passwordMenuOpen && (
                                <>
                                  <div className="fixed inset-0 z-10" onClick={() => setPasswordMenuOpen(false)} />
                                  <div className="absolute right-0 mt-1 w-56 z-20 bg-elevated border border-border rounded-sm shadow p-1" role="menu">
                                    <button
                                      type="button"
                                      role="menuitem"
                                      disabled={generateTempPasswordMutation.isPending}
                                      className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[13px] text-secondary hover:bg-subtle hover:text-primary disabled:opacity-50"
                                      onClick={() => { setPasswordMenuOpen(false); setConfirmDialog({
                                        open: true, title: 'Generate temporary password',
                                        description: `Generate a new temp password for ${selectedUser.username}?`,
                                        onConfirm: () => { generateTempPasswordMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                                      })}}
                                    >
                                      {generateTempPasswordMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Terminal className="h-4 w-4 mr-2" />}
                                      Generate temporary password
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          </RequireRole>
                        </div>
                      </CardContent>
                    </Card>

                    <Card>
                      <CardHeader>
                        <CardTitle>Password Verification</CardTitle>
                        <CardDescription>Test if the user&apos;s LDAP password is valid</CardDescription>
                      </CardHeader>
                      <CardContent>
                        <form onSubmit={handleVerify} className="flex gap-2 items-end">
                          <div className="flex-1">
                            <Input
                              type="password"
                              value={verifyPassword}
                              onChange={(e) => setVerifyPassword(e.target.value)}
                              placeholder="Enter password to verify"
                            />
                          </div>
                          <Button type="submit" variant="ghost" disabled={!verifyPassword || verifyMutation.isPending}>
                            {verifyMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 mr-2" />}
                            Verify
                          </Button>
                        </form>
                        {verifyResult && (
                          <div className={`mt-3 p-3 rounded-sm flex items-center gap-2 ${
                            verifyResult.valid
                              ? 'bg-green-50 dark:bg-green-950 text-green-700'
                              : 'bg-red-50 dark:bg-red-950 text-red-700'
                          }`}>
                            {verifyResult.valid ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                            <span className="text-sm font-medium">{verifyResult.message}</span>
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    <Card>
                      <CardHeader>
                        <CardTitle className="flex items-center gap-2">
                          <Clock className="h-5 w-5" />
                          Password History
                        </CardTitle>
                        <CardDescription>Recent password changes for {selectedUser.username}</CardDescription>
                      </CardHeader>
                      <CardContent>
                        {passwordHistory.length === 0 ? (
                          <p className="text-center py-8 text-muted-foreground">No password history found</p>
                        ) : (
                          <div className="space-y-3">
                            {passwordHistory.map((item) => (
                              <div key={item.id} className="flex items-center justify-between p-3 border rounded-sm">
                                <div className="flex items-center gap-3">
                                  {item.success ? <CheckCircle className="h-4 w-4 text-green-500" /> : <XCircle className="h-4 w-4 text-red-500" />}
                                  <div>
                                    <div className="font-medium text-sm">
                                      {item.changes?.ldap === 'success' ? 'LDAP + ' : ''}
                                      {item.changes?.authentik === 'success' ? 'Authentik' : ''}
                                      {item.changes?.authentik === 'skipped' ? 'LDAP only (Authentik skipped)' : ''}
                                    </div>
                                    <div className="text-xs text-muted-foreground">{new Date(item.timestamp).toLocaleString()}</div>
                                  </div>
                                </div>
                                <Badge variant={item.success ? 'success' : 'destructive'}>
                                  {item.success ? 'Success' : 'Failed'}
                                </Badge>
                              </div>
                            ))}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>

                  {/* Tab 3: Services */}
                  <TabsContent value="services" className="space-y-6">
                    {/* Services grid */}
                    {profile?.services?.length > 0 && (
                      <Card>
                        <CardHeader>
                          <CardTitle className="flex items-center gap-2">
                            <Shield className="h-5 w-5" />
                            Assigned Services
                          </CardTitle>
                          <CardDescription>Services accessible based on group membership</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                            {profile.services.map(service => {
                              const IconComponent = SERVICE_ICONS[service.icon] || Shield
                              return (
                                <div key={service.id} className={`border rounded p-4 ${
                                  service.hasAccess ? 'border-green-200 bg-green-50 dark:bg-green-950/20' : 'border-muted opacity-60'
                                }`}>
                                  <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-3">
                                      <div className={`p-2 rounded-sm ${service.hasAccess ? 'bg-green-100 dark:bg-green-900' : 'bg-muted'}`}>
                                        <IconComponent className={`h-5 w-5 ${service.hasAccess ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'}`} />
                                      </div>
                                      <div>
                                        <p className="font-medium">{service.name}</p>
                                        <p className="text-sm text-muted-foreground">{service.description}</p>
                                      </div>
                                    </div>
                                    {service.hasAccess ? <CheckCircle className="h-5 w-5 text-green-500" /> : <XCircle className="h-5 w-5 text-muted-foreground" />}
                                  </div>
                                  {service.hasAccess && service.url && (
                                    <div className="mt-4 pt-4 border-t flex gap-2">
                                      <Button variant="ghost" size="sm" className="flex-1" onClick={() => window.open(service.url, '_blank')}>
                                        <ExternalLink className="h-3 w-3 mr-1" />Open
                                      </Button>
                                      <Button variant="ghost" size="sm" onClick={() => copyToClipboard(service.url)}>
                                        <Copy className="h-3 w-3" />
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        </CardContent>
                      </Card>
                    )}

                    {/* Add to Groove */}
                    <Card>
                      <CardHeader>
                        <div className="flex items-center justify-between">
                          <div>
                            <CardTitle className="flex items-center gap-2">
                              <Network className="h-5 w-5" />
                              Add to Groove
                            </CardTitle>
                            <CardDescription>Grant service access by adding user to the required group</CardDescription>
                          </div>
                          <Button size="sm" onClick={() => setShowAddService(true)}>
                            <Plus className="h-4 w-4 mr-2" />
                            Assign Service
                          </Button>
                        </div>
                      </CardHeader>
                      <CardContent>
                        <p className="text-sm text-muted-foreground">
                          Select a service below to automatically add {selectedUser.username} to the groups that grant access.
                        </p>
                      </CardContent>
                    </Card>

                    {/* Add Service Dialog */}
                    {showAddService && (
                      <Card>
                        <CardHeader>
                          <CardTitle>Assign Service to User</CardTitle>
                          <CardDescription>Select a service to add {selectedUser.username} to the required groups</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <div className="space-y-4">
                            <Select value={selectedService} onValueChange={setSelectedService}>
                              <SelectTrigger>
                                <SelectValue placeholder="Select a service..." />
                              </SelectTrigger>
                              <SelectContent>
                                {serviceOptions.map(s => (
                                  <SelectItem key={s.id} value={s.id.toString()}>
                                    <div className="flex items-center gap-2">
                                      <span>{s.service_name}</span>
                                      <span className="text-xs text-muted-foreground">({s.groups?.length || 0} groups)</span>
                                    </div>
                                  </SelectItem>
                                ))}
                                {serviceOptions.length === 0 && (
                                  <SelectItem value="__none__" disabled>No unassigned services available</SelectItem>
                                )}
                              </SelectContent>
                            </Select>
                            <div className="flex gap-2">
                              <Button onClick={handleAddServiceSubmit} disabled={!selectedService || addUserToGroupMutation.isPending}>
                                {addUserToGroupMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                                Add to Groups
                              </Button>
                              <Button variant="ghost" onClick={() => { setShowAddService(false); setSelectedService('') }}>
                                Cancel
                              </Button>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    )}

                    {/* Groups list */}
                    {userGroups.length > 0 && (
                      <Card>
                        <CardHeader>
                          <CardTitle className="flex items-center gap-2">
                            <Users className="h-5 w-5" />
                            Group Memberships
                          </CardTitle>
                          <CardDescription>Groups this user belongs to</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <div className="space-y-3">
                            {userGroups.map(group => (
                              <div key={group.id} className="border rounded p-4">
                                <div className="flex items-center justify-between mb-2">
                                  <div>
                                    <p className="font-medium">{group.name}</p>
                                    <p className="text-sm text-muted-foreground">{group.description}</p>
                                  </div>
                                  <Badge variant="ghost">{group.memberCount || 0} members</Badge>
                                </div>
                                {group.services?.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-1">
                                    {group.services.map(svc => (
                                      <Badge key={svc.id} variant="neutral">{svc.name}</Badge>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </CardContent>
                      </Card>
                    )}
                  </TabsContent>
                </Tabs>

                <ConfirmDialog
                  open={confirmDialog.open}
                  onClose={() => setConfirmDialog({ open: false })}
                  onConfirm={confirmDialog.onConfirm}
                  title={confirmDialog.title}
                  description={confirmDialog.description}
                  loading={forceResetMutation.isPending || inviteUserMutation.isPending || generateTempPasswordMutation.isPending}
                />

                <CreateUserDialog
                  open={showCreateUser}
                  onClose={() => setShowCreateUser(false)}
                  onConfirm={(data) => createUserMutation.mutate(data)}
                />

                <OnboardingWizard
                  open={showOnboarding}
                  onClose={() => setShowOnboarding(false)}
                />

                <ImportCSVDialog
                  open={showImportDialog}
                  onClose={() => setShowImportDialog(false)}
                  onImport={(rows) => importCSVMutation.mutate(rows)}
                  isLoading={importCSVMutation.isPending}
                  results={importResults}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* Mobile drill-down overlay */}
      {isMobile && selectedUser && (
        <div
          className="fixed inset-0 z-50 bg-background animate-in slide-in-from-bottom-4 fade-in duration-200"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {/* Back button */}
          <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm border-b px-4 py-3 flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSwipeBack}
              className="gap-1"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            <div className="flex-1 min-w-0">
              <p className="font-medium text-sm truncate">{selectedUser.name || selectedUser.username}</p>
              <p className="text-xs text-muted-foreground truncate">{selectedUser.username}</p>
            </div>
            <Badge variant={selectedUser.isActive !== false ? 'default' : 'secondary'}>
              {selectedUser.isActive !== false ? 'Active' : 'Inactive'}
            </Badge>
          </div>

          {/* Detail content */}
          <div className="overflow-y-auto h-[calc(100vh-80px)] pb-8">
            <Tabs key={selectedUser.id + activeTab} value={activeTab} onValueChange={(value) => { setActiveTab(value); setPasswordMenuOpen(false) }}>
              <div className="overflow-x-auto border-b">
                <TabsList className="w-full min-w-[300px] grid grid-cols-3 bg-transparent justify-start px-4 h-auto">
                  <TabsTrigger value="profile" className="data-[state=active]:bg-muted"><User className="h-4 w-4 mr-2" />Profile</TabsTrigger>
                  <TabsTrigger value="password" className="data-[state=active]:bg-muted"><Key className="h-4 w-4 mr-2" />Password</TabsTrigger>
                  <TabsTrigger value="services" className="data-[state=active]:bg-muted"><Server className="h-4 w-4 mr-2" />Services</TabsTrigger>
                </TabsList>
              </div>

              {/* Tab 1: Profile */}
              <TabsContent value="profile" className="m-0">
                {loadingProfile ? <SkeletonCard /> : (
                <Card className="rounded-none border-x-0 border-b-0">
                  <CardHeader>
                    <CardTitle className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <UserCircle className="h-8 w-8 text-primary" />
                        <div>
                          <span className="text-2xl">{profile?.name || selectedUser.username}</span>
                          <p className="text-sm text-muted-foreground font-normal">{selectedUser.username}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" onClick={() => { setEditingUser(true); setEditName(profile?.name || selectedUser.username || ''); setEditEmail(profile?.email || '') }}>
                          <Edit3 className="h-3.5 w-3.5 mr-1" />Edit
                        </Button>
                      </div>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {editingUser ? (
                      <div className="space-y-4">
                        <div className="space-y-2">
                          <Label htmlFor="editName">Name</Label>
                          <Input id="editName" value={editName} onChange={e => setEditName(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="editEmail">Email</Label>
                          <Input id="editEmail" value={editEmail} onChange={e => setEditEmail(e.target.value)} />
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" onClick={() => updateUserMutation.mutate({ id: selectedUser.id, data: { name: editName, email: editEmail } })}>
                            Save
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => setEditingUser(false)}>Cancel</Button>
                        </div>
                        <div className="flex gap-2 pt-2 border-t">
                          <Button variant="ghost" size="sm" onClick={() => setConfirmDialog({
                            open: true, title: selectedUser.isActive !== false ? 'Deactivate User' : 'Activate User',
                            description: `${selectedUser.isActive !== false ? 'Deactivate' : 'Activate'} ${selectedUser.username}?`,
                            onConfirm: () => { updateUserMutation.mutate({ id: selectedUser.id, data: { is_active: selectedUser.isActive === false } }); setConfirmDialog({ open: false }) }
                          })}>
                            {selectedUser.isActive !== false ? 'Deactivate' : 'Activate'}
                          </Button>
                          <RequireRole roles={['admin']}>
                            <Button variant="destructive" size="sm" onClick={() => setConfirmDialog({
                              open: true, title: 'Delete User',
                              description: `Permanently delete ${selectedUser.username}? This cannot be undone.`,
                              onConfirm: () => { deleteUserMutation.mutate(selectedUser.id); setConfirmDialog({ open: false }) }
                            })}>
                              <Trash2 className="h-3.5 w-3.5 mr-1" />Delete
                            </Button>
                          </RequireRole>
                        </div>
                      </div>
                    ) : (
                    <div className="space-y-4">
                      <DetailRow label="Username" value={profile?.username} />
                      <DetailRow label="Employee Number" value={profile?.employeeNumber} />
                      <DetailRow label="Email" value={profile?.email} />
                      <DetailRow label="Alternate Email" value={profile?.altEmail} />
                      <DetailRow label="Status" value={
                        <Badge variant={selectedUser.isActive !== false ? 'default' : 'secondary'}>
                          {selectedUser.isActive !== false ? 'Active' : 'Inactive'}
                        </Badge>
                      } />
                      <DetailRow label="Last Password Change" value={
                        profile?.password?.lastChanged
                          ? new Date(profile.password.lastChanged).toLocaleDateString()
                          : 'N/A'
                      } />
                      <DetailRow label="Account Created" value={
                        profile?.created ? new Date(profile.created).toLocaleDateString() : 'N/A'
                      } />
                      <DetailRow label="Last Login" value={
                        profile?.lastLogin ? new Date(profile.lastLogin).toLocaleDateString() : 'N/A'
                      } />
                      <DetailRow label="Role" value={
                        (() => {
                          const rbacEntry = rbacUsers.find(u => u.email === profile?.email || u.oidc_sub === profile?.sub)
                          if (!rbacEntry) return '—'
                          return (
                            <div className="flex items-center gap-1.5">
                              <Badge variant="default">{rbacEntry.role_name || 'viewer'}</Badge>
                              {rbacEntry.matchedGroup && (
                                <span className="text-[11px] text-tertiary" title={`Matched via group: ${rbacEntry.matchedGroup}`}>
                                  via {rbacEntry.matchedGroup}
                                </span>
                              )}
                            </div>
                          )
                        })()
                      } />
                    </div>
                    )}
                    {profile?.groups?.length > 0 && (
                      <div className="mt-6 pt-4 border-t">
                        <p className="text-sm font-medium mb-3">Groups</p>
                        <div className="flex flex-wrap gap-2">
                          {profile.groups.map(group => (
                            <Badge key={group} variant="ghost">{group}</Badge>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
                )}
              </TabsContent>

              {/* Tab 2: Password */}
              <TabsContent value="password" className="m-0">
                <Card className="rounded-none border-x-0 border-b-0">
                  <CardHeader>
                    <CardTitle>Password Management</CardTitle>
                    <CardDescription>Manage password, reset, or verify for {selectedUser.username}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="flex items-center justify-between p-4 border rounded">
                      <div>
                        <p className="font-medium">Password Status</p>
                        <p className="text-sm text-muted-foreground">
                          {profile?.password?.hasPassword ? 'Active' : 'Not set'}
                        </p>
                      </div>
                      {profile?.password?.hasPassword ? (
                        <Badge variant="ghost" className="border-green-500 text-green-600">
                          <CheckCircle className="h-3 w-3 mr-1" />Active
                        </Badge>
                      ) : (
                        <Badge variant="danger"><XCircle className="h-3 w-3 mr-1" />None</Badge>
                      )}
                    </div>

                    {expiration && (
                      <div className="p-4 border rounded">
                        <p className="text-sm font-medium">Expiration</p>
                        <p className="text-sm text-muted-foreground">
                          Expires: {new Date(expiration.expiration).toLocaleDateString()}
                          {expiration.expires && ` (${Math.ceil((new Date(expiration.expiration) - new Date()) / (1000 * 60 * 60 * 24))} days remaining)`}
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <RequireRole roles={['admin', 'password_manager']}>
                        <Button onClick={() => setConfirmDialog({
                          open: true, title: 'Send set-password link',
                          description: `Send a set-password link to ${profile?.altEmail || profile?.email || selectedUser.username}?`,
                          onConfirm: () => { inviteUserMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                        })} disabled={inviteUserMutation.isPending}>
                          {inviteUserMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Mail className="h-4 w-4 mr-2" />}
                          Send set-password link
                        </Button>
                      </RequireRole>
                      <RequireRole roles={['admin', 'password_manager']}>
                        <Button variant="ghost" onClick={() => setConfirmDialog({
                          open: true, title: 'Force reset',
                          description: "This signs the user out everywhere and locks their account. They'll get a 24-hour link to set a new password.",
                          onConfirm: () => { forceResetMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                        })} disabled={forceResetMutation.isPending}>
                          {forceResetMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
                          Force reset
                        </Button>
                      </RequireRole>
                      <RequireRole roles={['admin', 'password_manager']}>
                        <div className="relative">
                          <Button variant="icon-only" size="icon" aria-label="More password actions" aria-haspopup="menu" aria-expanded={passwordMenuOpen} onClick={() => setPasswordMenuOpen((open) => !open)}>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                          {passwordMenuOpen && (
                            <>
                              <div className="fixed inset-0 z-10" onClick={() => setPasswordMenuOpen(false)} />
                              <div className="absolute right-0 mt-1 w-56 z-20 bg-elevated border border-border rounded-sm shadow p-1" role="menu">
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={generateTempPasswordMutation.isPending}
                                  className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[13px] text-secondary hover:bg-subtle hover:text-primary disabled:opacity-50"
                                  onClick={() => { setPasswordMenuOpen(false); setConfirmDialog({
                                    open: true, title: 'Generate temporary password',
                                    description: `Generate a new temp password for ${selectedUser.username}?`,
                                    onConfirm: () => { generateTempPasswordMutation.mutate(selectedUser.username); setConfirmDialog({ open: false }) }
                                  })}}
                                >
                                  {generateTempPasswordMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Terminal className="h-4 w-4 mr-2" />}
                                  Generate temporary password
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </RequireRole>
                    </div>
                  </CardContent>
                </Card>

                <Card className="rounded-none border-x-0 border-b-0">
                  <CardHeader>
                    <CardTitle>Password Verification</CardTitle>
                    <CardDescription>Test if the user&apos;s LDAP password is valid</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleVerify} className="flex gap-2 items-end">
                      <div className="flex-1">
                        <Input
                          type="password"
                          value={verifyPassword}
                          onChange={(e) => setVerifyPassword(e.target.value)}
                          placeholder="Enter password to verify"
                        />
                      </div>
                      <Button type="submit" variant="ghost" disabled={!verifyPassword || verifyMutation.isPending}>
                        {verifyMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 mr-2" />}
                        Verify
                      </Button>
                    </form>
                    {verifyResult && (
                      <div className={`mt-3 p-3 rounded-sm flex items-center gap-2 ${
                        verifyResult.valid
                          ? 'bg-green-50 dark:bg-green-950 text-green-700'
                          : 'bg-red-50 dark:bg-red-950 text-red-700'
                      }`}>
                        {verifyResult.valid ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                        <span className="text-sm font-medium">{verifyResult.message}</span>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className="rounded-none border-x-0 border-b-0">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Clock className="h-5 w-5" />
                      Password History
                    </CardTitle>
                    <CardDescription>Recent password changes for {selectedUser.username}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {passwordHistory.length === 0 ? (
                      <p className="text-center py-8 text-muted-foreground">No password history found</p>
                    ) : (
                      <div className="space-y-3">
                        {passwordHistory.map((item) => (
                          <div key={item.id} className="flex items-center justify-between p-3 border rounded-sm">
                            <div className="flex items-center gap-3">
                              {item.success ? <CheckCircle className="h-4 w-4 text-green-500" /> : <XCircle className="h-4 w-4 text-red-500" />}
                              <div>
                                <div className="font-medium text-sm">
                                  {item.changes?.ldap === 'success' ? 'LDAP + ' : ''}
                                  {item.changes?.authentik === 'success' ? 'Authentik' : ''}
                                  {item.changes?.authentik === 'skipped' ? 'LDAP only (Authentik skipped)' : ''}
                                </div>
                                <div className="text-xs text-muted-foreground">{new Date(item.timestamp).toLocaleString()}</div>
                              </div>
                            </div>
                            <Badge variant={item.success ? 'success' : 'destructive'}>
                              {item.success ? 'Success' : 'Failed'}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Tab 3: Services */}
              <TabsContent value="services" className="m-0">
                {profile?.services?.length > 0 && (
                  <Card className="rounded-none border-x-0 border-b-0">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <Shield className="h-5 w-5" />
                        Assigned Services
                      </CardTitle>
                      <CardDescription>Services accessible based on group membership</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-3">
                        {profile.services.map(service => {
                          const IconComponent = SERVICE_ICONS[service.icon] || Shield
                          return (
                            <div key={service.id} className={`border rounded p-4 ${
                              service.hasAccess ? 'border-green-200 bg-green-50 dark:bg-green-950/20' : 'border-muted opacity-60'
                            }`}>
                              <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                  <div className={`p-2 rounded-sm ${service.hasAccess ? 'bg-green-100 dark:bg-green-900' : 'bg-muted'}`}>
                                    <IconComponent className={`h-5 w-5 ${service.hasAccess ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'}`} />
                                  </div>
                                  <div>
                                    <p className="font-medium">{service.name}</p>
                                    <p className="text-sm text-muted-foreground">{service.description}</p>
                                  </div>
                                </div>
                                {service.hasAccess ? <CheckCircle className="h-5 w-5 text-green-500" /> : <XCircle className="h-5 w-5 text-muted-foreground" />}
                              </div>
                              {service.hasAccess && service.url && (
                                <div className="mt-3 pt-3 border-t flex gap-2">
                                  <Button variant="ghost" size="sm" className="flex-1" onClick={() => window.open(service.url, '_blank')}>
                                    <ExternalLink className="h-3 w-3 mr-1" />Open
                                  </Button>
                                  <Button variant="ghost" size="sm" onClick={() => copyToClipboard(service.url)}>
                                    <Copy className="h-3 w-3" />
                                  </Button>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </CardContent>
                  </Card>
                )}

                <Card className="rounded-none border-x-0 border-b-0">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle className="flex items-center gap-2">
                          <Network className="h-5 w-5" />
                          Add to Groove
                        </CardTitle>
                        <CardDescription>Grant service access by adding user to the required group</CardDescription>
                      </div>
                      <Button size="sm" onClick={() => setShowAddService(true)}>
                        <Plus className="h-4 w-4 mr-2" />
                        Assign Service
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm text-muted-foreground">
                      Select a service below to automatically add {selectedUser.username} to the groups that grant access.
                    </p>
                  </CardContent>
                </Card>

                {showAddService && (
                  <Card className="rounded-none border-x-0 border-b-0">
                    <CardHeader>
                      <CardTitle>Assign Service to User</CardTitle>
                      <CardDescription>Select a service to add {selectedUser.username} to the required groups</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-4">
                        <Select value={selectedService} onValueChange={setSelectedService}>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a service..." />
                          </SelectTrigger>
                          <SelectContent>
                            {serviceOptions.map(s => (
                              <SelectItem key={s.id} value={s.id.toString()}>
                                <div className="flex items-center gap-2">
                                  <span>{s.service_name}</span>
                                  <span className="text-xs text-muted-foreground">({s.groups?.length || 0} groups)</span>
                                </div>
                              </SelectItem>
                            ))}
                            {serviceOptions.length === 0 && (
                              <SelectItem value="__none__" disabled>No unassigned services available</SelectItem>
                            )}
                          </SelectContent>
                        </Select>
                        <div className="flex gap-2">
                          <Button onClick={handleAddServiceSubmit} disabled={!selectedService || addUserToGroupMutation.isPending}>
                            {addUserToGroupMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                            Add to Groups
                          </Button>
                          <Button variant="ghost" onClick={() => { setShowAddService(false); setSelectedService('') }}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )}

                {userGroups.length > 0 && (
                  <Card className="rounded-none border-x-0 border-b-0">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <Users className="h-5 w-5" />
                        Group Memberships
                      </CardTitle>
                      <CardDescription>Groups this user belongs to</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-3">
                        {userGroups.map(group => (
                          <div key={group.id} className="border rounded p-4">
                            <div className="flex items-center justify-between mb-2">
                              <div>
                                <p className="font-medium">{group.name}</p>
                                <p className="text-sm text-muted-foreground">{group.description}</p>
                              </div>
                              <Badge variant="ghost">{group.memberCount || 0} members</Badge>
                            </div>
                            {group.services?.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {group.services.map(svc => (
                                  <Badge key={svc.id} variant="neutral">{svc.name}</Badge>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                )}
              </TabsContent>
            </Tabs>
          </div>
        </div>
      )}

      {/* Mobile list-only when no user selected */}
      {isMobile && !selectedUser && (
        <div
          className="fixed inset-0 z-40 bg-background"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <div className="h-full overflow-y-auto">
            {/* Mobile search */}
            <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm border-b px-4 py-3">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search users..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            {/* Mobile user list */}
            <div className="px-4 py-4 space-y-2">
              {isLoading ? (
                <div className="space-y-2"><SkeletonList items={8} /></div>
              ) : (
                users?.map((user) => (
                  <button
                    key={user.id}
                    onClick={() => { setSelectedUser(user); setActiveTab('profile') }}
                    className="w-full text-left p-4 border rounded-sm hover:bg-muted/50 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="p-2 rounded-sm bg-primary/10">
                          <User className="h-5 w-5 text-primary" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-sm truncate">{user.name || user.username}</p>
                          <p className="text-xs text-muted-foreground truncate">{user.username}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!user.isActive && <Badge variant="neutral" className="text-xs">Inactive</Badge>}
                        {!user.hasPassword ? (
                          <Badge variant="neutral" className="text-xs">No PW</Badge>
                        ) : (
                          <Badge variant="ghost" className="text-xs">OK</Badge>
                        )}
                        <ArrowLeft className="h-4 w-4 rotate-180 text-muted-foreground" />
                      </div>
                    </div>
                  </button>
                ))
              )}
              {users?.length === 0 && (
                <div className="text-center py-12 text-muted-foreground">
                  <User className="h-12 w-12 mx-auto mb-3 opacity-50" />
                  <p>No users found</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Error banner (desktop only, shown when no selected user) */}
      {usersError && !selectedUser && (
        <div className="flex items-center gap-2 p-4 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-sm text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load users: {usersError.message}</span>
        </div>
      )}
    </div>
  )
}

function CreateUserDialog({ open, onClose, onConfirm }) {
  const [username, setUsername] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [sendInvite, setSendInvite] = useState(false)

  const { data: allGroups = [] } = useQuery({
    queryKey: ['groups-list'],
    queryFn: () => apiClient.getGroups(),
  })

  const [selectedGroups, setSelectedGroups] = useState([])

  const toggleGroup = (groupId) => {
    setSelectedGroups(prev =>
      prev.includes(groupId) ? prev.filter(g => g !== groupId) : [...prev, groupId]
    )
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    if (!username.trim()) { toast.error('Username is required'); return }
    const data = {
      username: username.trim(),
      name: name.trim() || username.trim(),
      email: email.trim() || `${username.trim()}@spectres.co.za`,
      groups: selectedGroups,
    }
    onConfirm(data)
    if (sendInvite) {
      setTimeout(() => apiClient.inviteUser(username.trim()).catch(() => {}), 500)
    }
    setUsername(''); setName(''); setEmail(''); setSelectedGroups([]); setSendInvite(false)
  }

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create User</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="newUsername">Username *</Label>
              <Input id="newUsername" value={username} onChange={e => setUsername(e.target.value)} placeholder="e.g., jdoe" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="newName">Display Name</Label>
              <Input id="newName" value={name} onChange={e => setName(e.target.value)} placeholder="John Doe" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="newEmail">Email</Label>
              <Input id="newEmail" value={email} onChange={e => setEmail(e.target.value)} placeholder="john@example.com" />
            </div>
            <div className="space-y-2">
              <Label>Groups</Label>
              <div className="max-h-[160px] overflow-y-auto border rounded p-2 space-y-1">
                {allGroups.map(g => (
                  <label key={g.id} className="flex items-center gap-2 text-sm cursor-pointer p-1 hover:bg-subtle rounded">
                    <input type="checkbox" checked={selectedGroups.includes(g.id)} onChange={() => toggleGroup(g.id)} className="rounded" />
                    <span>{g.name}</span>
                  </label>
                ))}
                {allGroups.length === 0 && <p className="text-sm text-tertiary text-center py-2">No groups available</p>}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={sendInvite} onChange={e => setSendInvite(e.target.checked)} className="rounded" />
              <span>Send password invite email after creation</span>
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Create User</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DetailRow({ label, value }) {
  return (
    <div className="flex justify-between items-start py-1">
      <span className="text-sm text-muted-foreground">{label}:</span>
      <span className="text-sm font-medium text-right">{value || 'N/A'}</span>
    </div>
  )
}

function ImportCSVDialog({ open, onClose, onImport, isLoading, results }) {
  const [csvText, setCsvText] = useState('')

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (event) => {
      setCsvText(event.target?.result || '')
    }
    reader.readAsText(file)
  }

  const parseCSV = (text) => {
    const lines = text.trim().split('\n')
    if (lines.length < 2) return []
    const headers = lines[0].split(',').map(h => h.trim().toLowerCase())
    const rows = []
    for (let i = 1; i < lines.length; i++) {
      const values = lines[i].split(',').map(v => v.trim().replace(/^"|"$/g, ''))
      const row = {}
      headers.forEach((h, idx) => {
        row[h] = values[idx] || ''
      })
      rows.push(row)
    }
    return rows
  }

  const handleImport = () => {
    const rows = parseCSV(csvText)
    if (rows.length === 0) {
      toast.error('No valid rows found in CSV')
      return
    }
    onImport(rows)
  }

  const handleClose = () => {
    setCsvText('')
    onClose()
  }

  return (
    <Dialog open={open} onClose={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Users from CSV</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label>Upload CSV File</Label>
            <Input type="file" accept=".csv" onChange={handleFileUpload} />
            <p className="text-xs text-muted-foreground">
              CSV must have headers: username, name, email, groups (optional), password (optional)
            </p>
          </div>

          {csvText && (
            <div className="space-y-2">
              <Label>Preview</Label>
              <div className="max-h-[200px] overflow-y-auto border rounded p-2 bg-muted text-xs font-mono whitespace-pre">
                {csvText.split('\n').slice(0, 6).join('\n')}
                {csvText.split('\n').length > 6 && '\n...'}
              </div>
            </div>
          )}

          {results && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm">
                <CheckCircle className="h-4 w-4 text-green-500" />
                <span>Successful: {results.successful}</span>
                <XCircle className="h-4 w-4 text-red-500 ml-4" />
                <span>Failed: {results.failed}</span>
              </div>
              {results.results?.filter(r => !r.success).length > 0 && (
                <div className="max-h-[120px] overflow-y-auto border rounded p-2 bg-red-50 text-xs">
                  <p className="font-medium text-red-700 mb-1">Failed rows:</p>
                  {results.results.filter(r => !r.success).map((r, i) => (
                    <div key={i} className="text-red-600">{r.username}: {r.error}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button onClick={handleImport} disabled={!csvText || isLoading}>
            {isLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
            Import {csvText ? parseCSV(csvText).length : 0} Users
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
