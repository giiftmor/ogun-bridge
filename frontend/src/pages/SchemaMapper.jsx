import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Save, TestTube, Plus, Trash2, AlertCircle, ArrowLeft, Search } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import toast from 'react-hot-toast'
import { useAppStore } from '@/store/useAppStore'
import { apiClient } from '@/services/api'

const MIN_SWIPE_DISTANCE = 50

export function SchemaMapper() {
  const queryClient = useQueryClient()
  const [testUserId, setTestUserId] = useState('')
  const [testResult, setTestResult] = useState(null)
  const [selectedMapping, setSelectedMapping] = useState(null)
  const [searchQuery, setSearchQuery] = useState('')
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const [isMobile, setIsMobile] = useState(() => window.innerWidth - (sidebarOpen ? 220 : 52) < 640)

  // Mobile detection
  useEffect(() => {
    const checkMobile = () => {
      const sidebarWidth = sidebarOpen ? 220 : 52
      setIsMobile(window.innerWidth - sidebarWidth < 640)
    }
    checkMobile()
    window.addEventListener('resize', checkMobile)
    return () => window.removeEventListener('resize', checkMobile)
  }, [sidebarOpen])

  // Swipe detection for mobile
  const [touchStart, setTouchStart] = useState(null)
  const [swiping, setSwiping] = useState(false)

  const handleTouchStart = (e) => {
    setTouchStart(e.touches[0].clientX)
    setSwiping(false)
  }

  const handleTouchMove = (e) => {
    if (touchStart === null) return
    const currentX = e.touches[0].clientX
    const diff = currentX - touchStart
    if (Math.abs(diff) > 10) setSwiping(true)
  }

  const handleTouchEnd = (e) => {
    if (touchStart === null || !swiping) {
      setTouchStart(null)
      return
    }
    const currentX = e.changedTouches[0].clientX
    const diff = currentX - touchStart
    if (diff > MIN_SWIPE_DISTANCE && selectedMapping) {
      setSelectedMapping(null)
      setSearchQuery('')
    }
    setTouchStart(null)
    setSwiping(false)
  }

  const handleSwipeBack = () => {
    if (selectedMapping) {
      setSelectedMapping(null)
      setSearchQuery('')
    }
  }

  const { data: mappings, isLoading } = useQuery({
    queryKey: ['field-mappings'],
    queryFn: apiClient.getFieldMappings.bind(apiClient),
  })

  const updateMutation = useMutation({
    mutationFn: apiClient.updateFieldMapping.bind(apiClient),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['field-mappings'] })
      toast.success('Mappings updated successfully!')
    },
  })

  const testMutation = useMutation({
    mutationFn: apiClient.testMapping.bind(apiClient),
    onSuccess: (data) => setTestResult(data),
    onError: (error) => setTestResult({ error: error.message }),
  })

  const handleTest = () => {
    if (!testUserId) {
      toast.error('Please enter a user ID to test')
      return
    }
    testMutation.mutate({ userId: testUserId, mappings })
  }

  const filteredMappings = mappings?.filter(m =>
    m.authentik_field?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    m.ldap_attribute?.toLowerCase().includes(searchQuery.toLowerCase())
  ) || []

  const requiredMappings = filteredMappings.filter(m => m.is_required)
  const optionalMappings = filteredMappings.filter(m => !m.is_required)

  // Desktop layout: unchanged split-panel
  if (!isMobile) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Schema Mapper</h1>
          <p className="text-muted-foreground mt-2">
            Configure how Authentik fields map to LDAP attributes
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Field Mappings</CardTitle>
            <CardDescription>
              Map Authentik user fields to LDAP attributes. Required fields must have values.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {requiredMappings.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-3 text-sm text-muted-foreground">
                    Required Attributes
                  </h3>
                  <div className="space-y-3">
                    {requiredMappings.map(m => (
                      <MappingRow
                        key={m.authentik_field}
                        authentikField={m.authentik_field}
                        ldapAttribute={m.ldap_attribute}
                        required={m.is_required}
                        description={m.description}
                        transformation={m.transformation}
                        locked={m.is_locked}
                        highlight={m.authentik_field === 'name || username'}
                      />
                    ))}
                  </div>
                </div>
              )}

              {optionalMappings.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-3 text-sm text-muted-foreground">
                    Optional Attributes
                  </h3>
                  <div className="space-y-3">
                    {optionalMappings.map(m => (
                      <MappingRow
                        key={m.authentik_field}
                        authentikField={m.authentik_field}
                        ldapAttribute={m.ldap_attribute}
                        required={m.is_required}
                        description={m.description}
                        transformation={m.transformation}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="flex gap-2 pt-4 border-t">
                <Button
                  onClick={() => updateMutation.mutate(mappings)}
                  disabled={updateMutation.isPending}
                >
                  <Save className="h-4 w-4 mr-2" />
                  Save Mappings
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <TestMappingCard
          testUserId={testUserId}
          setTestUserId={setTestUserId}
          testResult={testResult}
          testMutation={testMutation}
          handleTest={handleTest}
        />

        <Card>
          <CardHeader>
            <CardTitle>Mapping Guide</CardTitle>
          </CardHeader>
          <CardContent>
            <MappingGuide />
          </CardContent>
        </Card>
      </div>
    )
  }

  // Mobile layout: tap-to-navigate drill-down pattern
  return (
    <div
      className="fixed inset-0 bg-background"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div className="h-full overflow-y-auto">
        {/* No mapping selected: show list */}
        {!selectedMapping && (
          <div className="min-h-full">
            <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm border-b px-4 py-3">
              <div className="flex items-center justify-between mb-3">
                <h1 className="text-2xl font-bold tracking-tight">Schema Mapper</h1>
                <Button
                  size="sm"
                  onClick={() => updateMutation.mutate(mappings)}
                  disabled={updateMutation.isPending}
                >
                  <Save className="h-4 w-4 mr-1" />
                  Save
                </Button>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search fields..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            <div className="px-4 py-4 space-y-4">
              {isLoading ? (
                <div className="text-center py-8 text-muted-foreground">Loading mappings...</div>
              ) : (
                <>
                  {requiredMappings.length > 0 && (
                    <section>
                      <h3 className="font-semibold mb-3 text-sm text-muted-foreground">
                        Required Attributes
                      </h3>
                      <div className="space-y-2">
                        {requiredMappings.map(m => (
                          <button
                            key={m.authentik_field}
                            onClick={() => setSelectedMapping(m)}
                            className="w-full text-left"
                          >
                            <MappingCard mapping={m} />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {optionalMappings.length > 0 && (
                    <section>
                      <h3 className="font-semibold mb-3 text-sm text-muted-foreground">
                        Optional Attributes
                      </h3>
                      <div className="space-y-2">
                        {optionalMappings.map(m => (
                          <button
                            key={m.authentik_field}
                            onClick={() => setSelectedMapping(m)}
                            className="w-full text-left"
                          >
                            <MappingCard mapping={m} />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {filteredMappings.length === 0 && (
                    <div className="text-center py-12 text-muted-foreground">No mappings found</div>
                  )}
                </>
              )}

              <TestMappingMobile
                testUserId={testUserId}
                setTestUserId={setTestUserId}
                testResult={testResult}
                testMutation={testMutation}
                handleTest={handleTest}
              />
            </div>
          </div>
        )}

        {/* Mapping selected: show detail */}
        {selectedMapping && (
          <div className="min-h-full">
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
                <p className="font-medium text-sm truncate">{selectedMapping.authentik_field}</p>
                <p className="text-xs text-muted-foreground truncate">
                  → {selectedMapping.ldap_attribute}
                </p>
              </div>
              {selectedMapping.is_required && (
                <Badge variant="destructive" className="text-xs">Required</Badge>
              )}
              {selectedMapping.is_locked && (
                <Badge variant="secondary" className="text-xs">Locked</Badge>
              )}
            </div>

            <div className="px-4 py-4 space-y-4 pb-8">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-lg">Field Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <DetailRow label="Authentik Field" value={selectedMapping.authentik_field} />
                  <DetailRow label="LDAP Attribute" value={selectedMapping.ldap_attribute} />
                  <DetailRow label="Description" value={selectedMapping.description || '—'} />
                  {selectedMapping.transformation && (
                    <div className="flex items-start gap-2 p-3 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900 rounded-sm">
                      <AlertCircle className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-medium text-blue-700 dark:text-blue-300">Transformation</p>
                        <p className="text-sm text-blue-600 dark:text-blue-400">{selectedMapping.transformation}</p>
                      </div>
                    </div>
                  )}
                  <div className="flex gap-2 pt-2 border-t">
                    <Badge variant={selectedMapping.is_required ? 'destructive' : 'outline'}>
                      {selectedMapping.is_required ? 'Required' : 'Optional'}
                    </Badge>
                    {selectedMapping.is_locked && (
                      <Badge variant="secondary">Locked</Badge>
                    )}
                  </div>
                </CardContent>
              </Card>

              <TestMappingMobile
                testUserId={testUserId}
                setTestUserId={setTestUserId}
                testResult={testResult}
                testMutation={testMutation}
                handleTest={handleTest}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function MappingCard({ mapping }) {
  return (
    <div className={`p-4 rounded border transition-colors ${
      mapping.authentik_field === 'name || username'
        ? 'bg-yellow-50 dark:bg-yellow-950/20 border-yellow-300 dark:border-yellow-700'
        : 'hover:bg-muted/50'
    }`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-2 rounded-sm bg-primary/10">
            <AlertCircle className="h-4 w-4 text-primary" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-medium truncate">{mapping.authentik_field}</span>
              <span className="text-muted-foreground">→</span>
              <span className="font-mono text-sm font-medium truncate">{mapping.ldap_attribute}</span>
            </div>
            <p className="text-xs text-muted-foreground truncate">{mapping.description}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {mapping.is_required && <Badge variant="destructive" className="text-xs">Required</Badge>}
          {mapping.is_locked && <Badge variant="secondary" className="text-xs">Locked</Badge>}
        </div>
      </div>
      {mapping.transformation && (
        <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
          <strong>Transform:</strong> {mapping.transformation}
        </p>
      )}
    </div>
  )
}

function MappingRow({ authentikField, ldapAttribute, required, description, transformation, locked, highlight }) {
  return (
    <div className={`p-4 rounded border ${highlight ? 'bg-yellow-50 dark:bg-yellow-950/20 border-yellow-300 dark:border-yellow-700' : 'bg-muted/50'}`}>
      <div className="flex items-start gap-4">
        <div className="flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-medium">{authentikField}</span>
            <span className="text-muted-foreground">→</span>
            <span className="font-mono text-sm font-medium">{ldapAttribute}</span>
            {required && (
              <Badge variant="destructive" className="text-xs">Required</Badge>
            )}
            {locked && (
              <Badge variant="secondary" className="text-xs">Locked</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{description}</p>
          {transformation && (
            <div className="flex items-start gap-2 mt-2">
              <AlertCircle className="h-4 w-4 text-blue-500 mt-0.5 shrink-0" />
              <p className="text-xs text-blue-600 dark:text-blue-400">
                <strong>Transformation:</strong> {transformation}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function TestMappingCard({ testUserId, setTestUserId, testResult, testMutation, handleTest }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Test Mapping</CardTitle>
        <CardDescription>
          Preview how a user&apos;s data will be transformed for LDAP
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          <div className="flex gap-2">
            <Input
              placeholder="Enter username (e.g., akadmin)"
              value={testUserId}
              onChange={(e) => setTestUserId(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleTest()}
            />
            <Button
              onClick={handleTest}
              disabled={testMutation.isPending || !testUserId}
            >
              <TestTube className="h-4 w-4 mr-2" />
              Test
            </Button>
          </div>

          {testMutation.isPending && (
            <div className="text-center py-4 text-muted-foreground">Testing mapping...</div>
          )}

          {testResult && <TestResult result={testResult} />}
        </div>
      </CardContent>
    </Card>
  )
}

function TestMappingMobile({ testUserId, setTestUserId, testResult, testMutation, handleTest }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Test Mapping</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input
              placeholder="Enter username (e.g., akadmin)"
              value={testUserId}
              onChange={(e) => setTestUserId(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleTest()}
              className="flex-1"
            />
            <Button
              size="sm"
              onClick={handleTest}
              disabled={testMutation.isPending || !testUserId}
            >
              <TestTube className="h-4 w-4 mr-1" />
              Test
            </Button>
          </div>

          {testMutation.isPending && (
            <div className="text-center py-2 text-muted-foreground text-sm">Testing mapping...</div>
          )}

          {testResult && <TestResult result={testResult} />}
        </div>
      </CardContent>
    </Card>
  )
}

function MappingGuide() {
  return (
    <div className="space-y-4 text-sm">
      <div>
        <h4 className="font-semibold mb-2">Common Issues &amp; Solutions</h4>
        <ul className="list-disc list-inside space-y-1 text-muted-foreground">
          <li><strong>Invalid Attribute Syntax:</strong> Usually means a required field is missing or empty</li>
          <li><strong>Missing 'sn' (surname):</strong> Use fallback: name || username</li>
          <li><strong>Missing email:</strong> Generate: username@yourdomain.com</li>
          <li><strong>Empty 'cn' (common name):</strong> Use username as fallback</li>
        </ul>
      </div>

      <div>
        <h4 className="font-semibold mb-2">Transformation Syntax</h4>
        <ul className="list-disc list-inside space-y-1 text-muted-foreground">
          <li><code className="bg-muted px-1 py-0.5 rounded">field1 || field2</code> - Use field1 if exists, otherwise field2</li>
          <li><code className="bg-muted px-1 py-0.5 rounded">field + &quot;@domain.com&quot;</code> - Generate email from username</li>
          <li><code className="bg-muted px-1 py-0.5 rounded">default(&quot;value&quot;)</code> - Use default value if field is empty</li>
        </ul>
      </div>
    </div>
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

function TestResult({ result }) {
  if (result.error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-sm">
        <div className="flex items-start gap-2">
          <AlertCircle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
          <div>
            <h4 className="font-semibold text-red-900 dark:text-red-100">Test Failed</h4>
            <p className="text-sm text-red-700 dark:text-red-300 mt-1">{result.error}</p>
          </div>
        </div>
      </div>
    )
  }

  const failures = result.validations?.filter(v => v.status === 'fail') || []

  return (
    <div className="space-y-4">
      <div>
        <h4 className="font-semibold mb-2 text-sm">Authentik Data (Source)</h4>
        <div className="p-3 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900 rounded-sm">
          <pre className="text-xs overflow-auto">{JSON.stringify(result.source, null, 2)}</pre>
        </div>
      </div>

      <div>
        <h4 className="font-semibold mb-2 text-sm">Generated LDAP Entry</h4>
        <div className="p-3 bg-green-50 dark:bg-green-950/20 border border-green-200 dark:border-green-900 rounded-sm">
          <pre className="text-xs overflow-auto">{JSON.stringify(result.generated, null, 2)}</pre>
        </div>
      </div>

      {result.validations && (
        <div>
          <h4 className="font-semibold mb-2 text-sm">Validation</h4>
          {failures.length === 0 ? (
            <div className="p-3 bg-green-50 dark:bg-green-950/20 border border-green-200 dark:border-green-900 rounded-sm">
              <p className="text-sm text-green-700 dark:text-green-300">
                ✓ All required attributes present and valid
              </p>
            </div>
          ) : (
            <div className="p-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-sm">
              <p className="text-sm font-semibold text-red-900 dark:text-red-100 mb-2">
                Validation Errors:
              </p>
              <ul className="list-disc list-inside space-y-1 text-sm text-red-700 dark:text-red-300">
                {failures.map((f, i) => (
                  <li key={i}>{f.field} → {f.ldapAttribute}: {f.message}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
