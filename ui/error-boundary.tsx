import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportAgentDiagnostic } from './agent-report'

type Props = {
  children: ReactNode
  label?: string
  onBackup?: () => void
  onReset?: () => void
  compact?: boolean
}

type State = {
  hasError: boolean
  message: string
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: unknown): State {
    const message = error instanceof Error ? error.message : '界面渲染发生意外中断'
    return { hasError: true, message: message.slice(0, 240) }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Error captured cleanly by boundary; report sanitized digest without console spam.
    reportAgentDiagnostic({
      module: 'ui',
      errorCode: error?.name || 'render_crash',
      title: `界面渲染异常: ${this.props.label || '视图'}`,
      detail: `${error?.message || ''} ${info?.componentStack?.split('\n').slice(0, 3).join(' ') || ''}`.trim(),
    })
  }

  private retry = () => {
    this.setState({ hasError: false, message: '' })
  }

  render() {
    if (!this.state.hasError) return this.props.children
    if (this.props.compact) {
      return (
        <div
          role="alert"
          style={{
            display: 'grid',
            placeItems: 'center',
            gap: 8,
            padding: 14,
            height: '100%',
            width: '100%',
            background: '#16171d',
            color: '#d4d8e4',
            fontSize: 12,
            textAlign: 'center',
            borderRadius: 12,
          }}
        >
          <span>{this.props.label || '卡片渲染异常'}</span>
          <button
            type="button"
            onClick={this.retry}
            style={{
              padding: '4px 10px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.2)',
              background: 'rgba(255,255,255,0.08)',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 11.5,
            }}
          >
            重试显示
          </button>
        </div>
      )
    }
    return (
      <div
        role="alert"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: '#0e0e11',
          color: '#eceef5',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            maxWidth: 420,
            width: '100%',
            padding: 24,
            borderRadius: 18,
            background: '#181920',
            border: '1px solid rgba(255,255,255,0.14)',
            boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
            display: 'grid',
            gap: 14,
          }}
        >
          <strong style={{ fontSize: 16, fontWeight: 600 }}>
            {this.props.label || '界面遇到临时异常'}
          </strong>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: '#a5abb9' }}>
            已拦截此次渲染错误，本地数据仍安全保留。可尝试恢复显示或重新载入当前视图。
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              onClick={this.retry}
              style={{
                padding: '8px 14px',
                borderRadius: 10,
                border: 0,
                background: '#f2f3f7',
                color: '#111216',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              尝试恢复
            </button>
            <button
              type="button"
              onClick={() => location.reload()}
              style={{
                padding: '8px 14px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.18)',
                background: 'rgba(255,255,255,0.06)',
                color: '#eceef5',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              重新载入
            </button>
            {this.props.onBackup && (
              <button
                type="button"
                onClick={this.props.onBackup}
                style={{
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(255,255,255,0.06)',
                  color: '#eceef5',
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                导出备份 JSON
              </button>
            )}
            {this.props.onReset && (
              <button
                type="button"
                onClick={() => {
                  this.props.onReset?.()
                  this.retry()
                }}
                style={{
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: '1px solid rgba(255,130,130,0.34)',
                  background: 'rgba(255,118,118,0.12)',
                  color: '#ffc6c6',
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                重置空白画布
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
}
