import { useParams, Navigate } from 'react-router-dom'

export function ResetPassword() {
  const { token } = useParams()
  return <Navigate to={`/create-password/${token}`} replace />
}
